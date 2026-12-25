import type * as FirebaseFirestore from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { Router, Request, Response } from 'express';
import { db } from '../config/firebase';
import { stopTracking, withTrackingTransition } from '../services/driverTracking';
import { verifyFirebaseToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/rbac';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { successResponse, paginatedResponse } from '../utils/responseHelpers';
import { writeAuditLog } from '../utils/auditLogger';
import {
  createTripSchema,
  delayTripSchema,
  cancelTripSchema,
} from '../validation/tripSchemas';
import {
  COLLECTIONS,
  Trip,
  TripStatus,
  Bus,
  Driver,
  Route,
} from '@captain-campus/shared_types';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { kolkataDate } from '../utils/reportPeriod';

const router = Router();

/**
 * GET /api/v1/trips or /api/v1/admin/trips
 * List trips with optional filters: ?status=, ?busId=, ?routeId=, ?driverId=, ?date= (ISO date YYYY-MM-DD), ?page=, ?pageSize=
 */
router.get(
  '/',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { status, busId, routeId, driverId, date, search } = z.object({
      status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled', 'delayed']).optional(),
      busId: z.string().max(256).optional(), routeId: z.string().max(256).optional(), driverId: z.string().max(256).optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}(?:T.*)?$/).optional(),
      search: z.string().trim().max(120).default(''),
    }).parse(req.query);
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const pageSize = Math.max(1, Math.min(100, parseInt(req.query.pageSize as string, 10) || 20));

    let query: FirebaseFirestore.Query = db.collection(COLLECTIONS.TRIPS);

    if (status) {
      query = query.where('status', '==', status);
    }
    if (busId) {
      query = query.where('busId', '==', busId);
    }
    if (routeId) {
      query = query.where('routeId', '==', routeId);
    }
    if (driverId) {
      query = query.where('driverId', '==', driverId);
    }

    const snapshot = await query.get();
    let trips: Trip[] = [];
    snapshot.forEach((doc) => {
      trips.push(doc.data() as Trip);
    });

    if (date) {
      const datePrefix = date.split('T')[0];
      trips = trips.filter((trip) => {
        const time = Date.parse(trip.scheduledStart);
        return Number.isFinite(time) && kolkataDate(time) === datePrefix;
      });
    }
    if (search && trips.length) {
      const [buses, drivers, routes] = await Promise.all([
        db.collection(COLLECTIONS.BUSES).select('busNumber', 'registrationNumber').get(),
        db.collection(COLLECTIONS.DRIVERS).select('name').get(),
        db.collection(COLLECTIONS.ROUTES).select('routeName', 'routeCode').get(),
      ]);
      const labels = (docs: FirebaseFirestore.QueryDocumentSnapshot[], fields: string[]) =>
        new Map(docs.map((doc) => [doc.id, fields.map((field) => doc.get(field)).filter(Boolean).join(' ').toLowerCase()]));
      const busLabels = labels(buses.docs, ['busNumber', 'registrationNumber']);
      const driverNames = labels(drivers.docs, ['name']);
      const routeLabels = labels(routes.docs, ['routeName', 'routeCode']);
      const term = search.toLowerCase();
      trips = trips.filter((trip) => [busLabels.get(trip.busId), driverNames.get(trip.driverId), routeLabels.get(trip.routeId)]
        .some((value) => value?.includes(term)));
    }

    // Sort by scheduledStart desc
    trips.sort((a, b) => (Date.parse(b.scheduledStart) || 0) - (Date.parse(a.scheduledStart) || 0)
      || (a.tripId ?? '').localeCompare(b.tripId ?? ''));

    const total = trips.length;
    const startIndex = (page - 1) * pageSize;
    const paginatedTrips = trips.slice(startIndex, startIndex + pageSize);

    res.json(successResponse(paginatedResponse(paginatedTrips, total, page, pageSize)));
  })
);

/**
 * GET /api/v1/trips/:tripId
 * Get single trip
 */
router.get(
  '/:tripId',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { tripId } = req.params;
    const tripSnap = await db.collection(COLLECTIONS.TRIPS).doc(tripId).get();

    if (!tripSnap.exists) {
      throw new AppError(`Trip with ID '${tripId}' not found`, 404, 'TRIP_NOT_FOUND');
    }

    const trip = tripSnap.data() as Trip;
    res.json(successResponse(trip));
  })
);

/**
 * POST /api/v1/trips
 * Create trip:
 * - Validate bus exists, is active, doesn't have an in_progress trip already
 * - Validate driver exists and is active
 * - Validate route exists and is active
 * - Create with status: 'scheduled'
 */
router.post(
  '/',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const validatedData = createTripSchema.parse(req.body);

    const busRef = db.collection(COLLECTIONS.BUSES).doc(validatedData.busId);
    const driverRef = db.collection(COLLECTIONS.DRIVERS).doc(validatedData.driverId);
    const routeRef = db.collection(COLLECTIONS.ROUTES).doc(validatedData.routeId);

    const [busSnap, driverSnap, routeSnap] = await Promise.all([
      busRef.get(),
      driverRef.get(),
      routeRef.get(),
    ]);

    if (!busSnap.exists) {
      throw new AppError(`Bus with ID '${validatedData.busId}' not found`, 404, 'BUS_NOT_FOUND');
    }
    const busData = busSnap.data() as Bus;
    if (busData.status !== 'active') {
      throw new AppError(`Bus '${busData.busNumber}' is not active`, 400, 'BUS_NOT_ACTIVE');
    }

    // Check if bus already has an in_progress trip
    const activeBusTripSnap = await db
      .collection(COLLECTIONS.TRIPS)
      .where('busId', '==', validatedData.busId)
      .where('status', '==', 'in_progress')
      .limit(1)
      .get();

    if (!activeBusTripSnap.empty) {
      throw new AppError(
        `Bus '${busData.busNumber}' already has a trip in progress`,
        400,
        'BUS_ALREADY_IN_TRIP'
      );
    }

    if (!driverSnap.exists) {
      throw new AppError(`Driver with ID '${validatedData.driverId}' not found`, 404, 'DRIVER_NOT_FOUND');
    }
    const driverData = driverSnap.data() as Driver;
    if (driverData.status !== 'active') {
      throw new AppError(`Driver '${driverData.name}' is not active`, 400, 'DRIVER_NOT_ACTIVE');
    }
    if (driverData.currentBusId !== validatedData.busId) {
  throw new AppError(
    `Driver '${driverData.name}' is not assigned to the selected bus.`,
    400,
    'DRIVER_BUS_MISMATCH'
  );
}

    if (!routeSnap.exists) {
      throw new AppError(`Route with ID '${validatedData.routeId}' not found`, 404, 'ROUTE_NOT_FOUND');
    }
    const routeData = routeSnap.data() as Route;
    if (routeData.status !== 'active') {
      throw new AppError(`Route '${routeData.routeCode}' is not active`, 400, 'ROUTE_NOT_ACTIVE');
    }

    if (busData.currentRouteId !== validatedData.routeId) {
  throw new AppError(
    `Bus '${busData.busNumber}' is not assigned to the selected route.`,
    400,
    'BUS_ROUTE_MISMATCH'
  );
}
    const tripId = randomUUID();
    const now = new Date().toISOString();

const newTrip: Trip = {
  tripId,
  busId: validatedData.busId,
  driverId: validatedData.driverId,
  routeId: validatedData.routeId,
  scheduledStart: new Date(validatedData.scheduledStart).toISOString(),
  status: 'scheduled',

  ...(validatedData.scheduledEnd != null && {
    scheduledEnd: new Date(validatedData.scheduledEnd).toISOString(),
  }),

  ...(validatedData.notes?.trim() && {
    notes: validatedData.notes.trim(),
  }),

  createdAt: now,
  updatedAt: now,
};

    await db.collection(COLLECTIONS.TRIPS).doc(tripId).set(newTrip);

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'trip.created', // or trip state transition
      affectedCollection: COLLECTIONS.TRIPS,
      affectedDocId: tripId,
      after: newTrip as unknown as Record<string, unknown>,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.status(201).json(successResponse(newTrip, 'Trip scheduled successfully'));
  })
);

/**
 * PATCH /api/v1/trips/:tripId/start
 * Start trip:
 * - Verify trip is 'scheduled'
 * - Set status: 'in_progress', actualStart: now
 * - Update bus.currentTripId = tripId, driver.currentTripId = tripId
 */
router.patch(
  '/:tripId/start',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { tripId } = req.params;
    const tripRef = db.collection(COLLECTIONS.TRIPS).doc(tripId);
    const tripData = await db.runTransaction(async (batch) => {
      const tripSnap = await batch.get(tripRef);

      if (!tripSnap.exists) {
        throw new AppError(`Trip with ID '${tripId}' not found`, 404, 'TRIP_NOT_FOUND');
      }

      const tripData = tripSnap.data() as Trip;
      if (tripData.status !== 'scheduled' && tripData.status !== 'delayed') {
        throw new AppError(
          `Cannot start trip with status '${tripData.status}'. Trip must be scheduled or delayed.`,
          400,
          'INVALID_TRIP_STATUS'
        );
      }

      const now = new Date().toISOString();

      const busRef = db.collection(COLLECTIONS.BUSES).doc(tripData.busId);
      const driverRef = db.collection(COLLECTIONS.DRIVERS).doc(tripData.driverId);
      const [bus, driver] = await Promise.all([batch.get(busRef), batch.get(driverRef)]);
      if (bus.get('trackingSource') === 'mobile_gps') throw new AppError('The paired driver must confirm GPS readiness and start this trip.', 409, 'DRIVER_START_REQUIRED');
      if (!bus.exists || !driver.exists || bus.get('currentTripId') || driver.get('currentTripId')) throw new AppError('Bus or driver already in an active trip.', 409, 'ACTIVE_TRIP');
      if (driver.get('authUid') && (driver.get('status') !== 'active' || driver.get('currentBusId') !== bus.id || bus.get('driverId') !== driver.id)) {
        throw new AppError('The assigned driver account is unavailable.', 403, 'DRIVER_NOT_ACTIVE');
      }
      const [busyBus, busyDriver] = await Promise.all([
        batch.get(db.collection(COLLECTIONS.TRIPS).where('busId', '==', bus.id).where('status', '==', 'in_progress').limit(1)),
        batch.get(db.collection(COLLECTIONS.TRIPS).where('driverId', '==', driver.id).where('status', '==', 'in_progress').limit(1)),
      ]);
      if (!busyBus.empty || !busyDriver.empty) throw new AppError('Bus or driver already in an active trip.', 409, 'ACTIVE_TRIP');

      // Update trip
      batch.update(tripRef, {
        status: 'in_progress' as TripStatus,
        actualStart: now,
        updatedAt: now,
      });

      // Update bus

      batch.update(busRef, {
        currentTripId: tripId,
        currentRouteId: tripData.routeId,
        updatedAt: now,
      });

      // Update driver

      batch.update(driverRef, {
        currentTripId: tripId,
        updatedAt: now,
      });

      return tripData;
    });

    const updatedTrip = (await tripRef.get()).data() as Trip;

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'trip.started',
      affectedCollection: COLLECTIONS.TRIPS,
      affectedDocId: tripId,
      before: tripData as unknown as Record<string, unknown>,
      after: updatedTrip as unknown as Record<string, unknown>,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json(successResponse(updatedTrip, 'Trip started successfully'));
  })
);

/**
 * PATCH /api/v1/trips/:tripId/end
 * End trip:
 * - Verify trip is 'in_progress'
 * - Set status: 'completed', actualEnd: now
 * - Clear bus.currentTripId and driver.currentTripId
 */
router.patch(
  '/:tripId/end',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { tripId } = req.params;
    const tripRef = db.collection(COLLECTIONS.TRIPS).doc(tripId);
    const initial = await tripRef.get();
    if (!initial.exists) throw new AppError('Trip not found.', 404, 'TRIP_NOT_FOUND');
    const initialTrip = initial.data() as Trip;
    const finish = async (batch: FirebaseFirestore.Transaction, fenced: boolean) => {
      const tripSnap = await batch.get(tripRef);

      if (!tripSnap.exists) {
        throw new AppError(`Trip with ID '${tripId}' not found`, 404, 'TRIP_NOT_FOUND');
      }

      const tripData = tripSnap.data() as Trip;
      if (tripData.status === 'in_progress' && !fenced) throw new AppError('Trip state changed. Refresh and retry.', 409, 'TRACKING_VERSION_CHANGED');
      if (tripData.status !== 'in_progress') {
        throw new AppError(
          `Cannot end trip with status '${tripData.status}'. Only in-progress trips can be ended.`,
          400,
          'INVALID_TRIP_STATUS'
        );
      }

      const now = new Date().toISOString();

      batch.update(tripRef, {
        status: 'completed' as TripStatus,
        actualEnd: now,
        updatedAt: now,
      });

      const busRef = db.collection(COLLECTIONS.BUSES).doc(tripData.busId);
      batch.update(busRef, {
        currentTripId: adminFirestoreDelete(),
        updatedAt: now,
      });

      const driverRef = db.collection(COLLECTIONS.DRIVERS).doc(tripData.driverId);
      batch.update(driverRef, {
        currentTripId: adminFirestoreDelete(),
        updatedAt: now,
      });

      stopTracking(batch, tripData.driverId, 'trip_ended');
      return tripData;
    };
    const tripData = initialTrip.status === 'in_progress' && initialTrip.driverId
      ? await withTrackingTransition(initialTrip.driverId, 'trip_ended', async tx => {
          const current = await tx.get(tripRef);
          if (current.get('status') !== 'in_progress' || current.get('driverId') !== initialTrip.driverId) throw new AppError('Trip state changed. Refresh and retry.', 409, 'TRACKING_VERSION_CHANGED');
        }, async tx => ({ result: await finish(tx, true) }), true)
      : await db.runTransaction(tx => finish(tx, false));

    const updatedTrip = (await tripRef.get()).data() as Trip;

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'trip.ended',
      affectedCollection: COLLECTIONS.TRIPS,
      affectedDocId: tripId,
      before: tripData as unknown as Record<string, unknown>,
      after: updatedTrip as unknown as Record<string, unknown>,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json(successResponse(updatedTrip, 'Trip ended successfully'));
  })
);

/**
 * PATCH /api/v1/trips/:tripId/cancel
 * Cancel trip with optional reason:
 * - If in_progress: clear bus.currentTripId and driver.currentTripId
 * - Set status: 'cancelled'
 */
router.patch(
  '/:tripId/cancel',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { tripId } = req.params;
    const validatedData = cancelTripSchema.parse(req.body);

    const tripRef = db.collection(COLLECTIONS.TRIPS).doc(tripId);
    const initial = await tripRef.get();
    if (!initial.exists) throw new AppError('Trip not found.', 404, 'TRIP_NOT_FOUND');
    const initialTrip = initial.data() as Trip;
    const finish = async (batch: FirebaseFirestore.Transaction, fenced: boolean) => {
      const tripSnap = await batch.get(tripRef);

      if (!tripSnap.exists) {
        throw new AppError(`Trip with ID '${tripId}' not found`, 404, 'TRIP_NOT_FOUND');
      }

      const tripData = tripSnap.data() as Trip;
      if (tripData.status === 'in_progress' && !fenced) throw new AppError('Trip state changed. Refresh and retry.', 409, 'TRACKING_VERSION_CHANGED');
      if (tripData.status === 'completed' || tripData.status === 'cancelled') {
        throw new AppError(
          `Cannot cancel trip that is already ${tripData.status}`,
          400,
          'INVALID_TRIP_STATUS'
        );
      }

      const now = new Date().toISOString();

      const updatePayload: Partial<Trip> = {
        status: 'cancelled',
        ...(validatedData.reason ? { notes: `${tripData.notes ? tripData.notes + ' | ' : ''}Cancellation reason: ${validatedData.reason}` } : {}),
        updatedAt: now,
      };

      batch.update(tripRef, updatePayload);

      // If it was in progress, clear active bus and driver trip references
      if (tripData.status === 'in_progress') {
        stopTracking(batch, tripData.driverId, 'trip_cancelled');
        const busRef = db.collection(COLLECTIONS.BUSES).doc(tripData.busId);
        batch.update(busRef, {
          currentTripId: adminFirestoreDelete(),
          updatedAt: now,
        });

        const driverRef = db.collection(COLLECTIONS.DRIVERS).doc(tripData.driverId);
        batch.update(driverRef, {
          currentTripId: adminFirestoreDelete(),
          updatedAt: now,
        });
      }

      return tripData;
    };
    const tripData = initialTrip.status === 'in_progress' && initialTrip.driverId
      ? await withTrackingTransition(initialTrip.driverId, 'trip_cancelled', async tx => {
          const current = await tx.get(tripRef);
          if (current.get('status') !== 'in_progress' || current.get('driverId') !== initialTrip.driverId) throw new AppError('Trip state changed. Refresh and retry.', 409, 'TRACKING_VERSION_CHANGED');
        }, async tx => ({ result: await finish(tx, true) }), true)
      : await db.runTransaction(tx => finish(tx, false));

    const updatedTrip = (await tripRef.get()).data() as Trip;

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'trip.cancelled',
      affectedCollection: COLLECTIONS.TRIPS,
      affectedDocId: tripId,
      before: tripData as unknown as Record<string, unknown>,
      after: updatedTrip as unknown as Record<string, unknown>,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json(successResponse(updatedTrip, 'Trip cancelled successfully'));
  })
);

/**
 * PATCH /api/v1/trips/:tripId/delay
 * Mark delayed with delayMinutes and optional reason
 */
router.patch(
  '/:tripId/delay',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { tripId } = req.params;
    const validatedData = delayTripSchema.parse(req.body);

    const tripRef = db.collection(COLLECTIONS.TRIPS).doc(tripId);
    const tripData = await db.runTransaction(async (batch) => {
      const tripSnap = await batch.get(tripRef);

      if (!tripSnap.exists) {
        throw new AppError(`Trip with ID '${tripId}' not found`, 404, 'TRIP_NOT_FOUND');
      }

      const tripData = tripSnap.data() as Trip;
      if (tripData.status === 'completed' || tripData.status === 'cancelled') {
        throw new AppError(
          `Cannot delay trip that is already ${tripData.status}`,
          400,
          'INVALID_TRIP_STATUS'
        );
      }

      const now = new Date().toISOString();
      const updatePayload: Partial<Trip> = {
        status: tripData.status === 'in_progress' ? 'in_progress' : 'delayed',
        delayMinutes: (tripData.delayMinutes || 0) + validatedData.delayMinutes,
        notes: validatedData.reason
          ? `${tripData.notes ? tripData.notes + ' | ' : ''}Delay: +${validatedData.delayMinutes}m (${validatedData.reason})`
          : tripData.notes,
        updatedAt: now,
      };

      batch.update(tripRef, updatePayload);
      return tripData;
    });

    const updatedTrip = (await tripRef.get()).data() as Trip;

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'trip.started', // or status updated
      affectedCollection: COLLECTIONS.TRIPS,
      affectedDocId: tripId,
      before: tripData as unknown as Record<string, unknown>,
      after: updatedTrip as unknown as Record<string, unknown>,
      ipAddress: req.ip,
      userAgent: req.get('user-agent'),
    });

    res.json(successResponse(updatedTrip, `Trip delayed by ${validatedData.delayMinutes} minutes`));
  })
);

function adminFirestoreDelete() {
  return FieldValue.delete();
}

export default router;
