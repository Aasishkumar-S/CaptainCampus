import { Router, Request, Response } from 'express';
import { db } from '../config/firebase';
import { locationViewerLimiter } from '../middleware/rateLimiter';
import { verifyFirebaseToken } from '../middleware/auth';
import { isAdminCatalog, requireAdmin, requireCatalogAccess } from '../middleware/rbac';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { successResponse } from '../utils/responseHelpers';
import { writeAuditLog } from '../utils/auditLogger';
import { createBusSchema, updateBusSchema } from '../validation/busSchemas';
import {
  COLLECTIONS,
  Bus,
} from '@captain-campus/shared_types';
import { randomUUID } from 'node:crypto';
import { getTransitLocations } from '../utils/transitLocations';
import { documentId } from './boarding';

const router = Router();

/**
 * GET /api/v1/buses
 * List all active buses (students/authenticated users can access).
 * Augments bus data with live locations if available from RTDB.
 */
router.get(
  '/',
  verifyFirebaseToken,
  requireCatalogAccess,
  asyncHandler(async (req: Request, res: Response) => {
    const collection = db.collection(COLLECTIONS.BUSES);
    if (isAdminCatalog(req)) {
      const registry = await collection.get();
      return res.json(successResponse(registry.docs.map((doc) => ({ ...doc.data(), busId: doc.id }))));
    }
    const [buses, locations] = await Promise.all([
      collection.where('status', 'in', ['active', 'delayed', 'maintenance']).get(),
      req.query.includeLocations === 'false' ? undefined : getTransitLocations().catch(() => undefined),
    ]);
    res.json(successResponse(buses.docs.map((doc) => ({
      ...doc.data(), busId: doc.id, liveLocation: locations?.[doc.id],
    }))));
  })
);

/**
 * GET /api/v1/buses/:busId
 * Get single bus details.
 */
router.get(
  '/:busId',
  verifyFirebaseToken,
  asyncHandler(async (req: Request, res: Response) => {
    const { busId } = req.params;
    const busSnap = await db.collection(COLLECTIONS.BUSES).doc(busId).get();

    if (!busSnap.exists) {
      throw new AppError(`Bus with ID '${busId}' not found`, 404, 'BUS_NOT_FOUND');
    }

    const bus = busSnap.data() as Bus;
    res.json(successResponse(bus));
  })
);

/**
 * GET /api/v1/buses/:busId/location
 * Get live location from RTDB for a single bus.
 */
router.get(
  '/:busId/location',
  verifyFirebaseToken,
  locationViewerLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const busId = documentId.parse(req.params.busId);
    const locations = await getTransitLocations(busId);
    res.set('Cache-Control', 'no-store').json(successResponse(locations[busId] ?? null));
  })
);

/**
 * POST /api/v1/buses (or admin alias)
 * Create bus (admin only), validate with Zod, check duplicate registrationNumber.
 */
router.post(
  '/',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const validatedData = createBusSchema.parse(req.body);

    // Check for duplicate registrationNumber
    const existingReg = await db
      .collection(COLLECTIONS.BUSES)
      .where('registrationNumber', '==', validatedData.registrationNumber.toUpperCase())
      .limit(1)
      .get();

    if (!existingReg.empty) {
      throw new AppError(
        `Bus with registration number '${validatedData.registrationNumber}' already exists`,
        409,
        'DUPLICATE_REGISTRATION'
      );
    }

    const busId = randomUUID();
    const now = new Date().toISOString();

   const newBus: Bus & { trackingSource: 'unconfigured' } = {
  busId,
  busNumber: validatedData.busNumber,
  registrationNumber: validatedData.registrationNumber.toUpperCase(),
  capacity: validatedData.capacity,
  trackingSource: 'unconfigured',

  ...(validatedData.driverId != null && {
    driverId: validatedData.driverId,
  }),

  ...(validatedData.gpsDeviceId != null && {
    gpsDeviceId: validatedData.gpsDeviceId,
  }),

  ...(validatedData.currentRouteId != null && {
    currentRouteId: validatedData.currentRouteId,
  }),

  status: validatedData.status,
  ...(validatedData.make !== undefined && { make: validatedData.make }),
  ...(validatedData.model !== undefined && { model: validatedData.model }),
  ...(validatedData.year !== undefined && { year: validatedData.year }),
  createdAt: now,
  updatedAt: now,
};

    await db.collection(COLLECTIONS.BUSES).doc(busId).set(newBus);

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'bus.created',
      affectedCollection: COLLECTIONS.BUSES,
      affectedDocId: busId,
      after: newBus as unknown as Record<string, unknown>,
      ipAddress: req.ip,
    });

    res.status(201).json(successResponse(newBus, 'Bus created successfully'));
  })
);

/**
 * PATCH /api/v1/buses/:busId
 * Update bus (admin only), validate with Zod.
 */
router.patch(
  '/:busId',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { busId } = req.params;
    const validatedData = updateBusSchema.parse(req.body);

    const busRef = db.collection(COLLECTIONS.BUSES).doc(busId);
    const busSnap = await busRef.get();

    if (!busSnap.exists) {
      throw new AppError(`Bus with ID '${busId}' not found`, 404, 'BUS_NOT_FOUND');
    }

    const beforeData = busSnap.data() as Bus;

    // Check duplicate registrationNumber if changed
    if (
      validatedData.registrationNumber &&
      validatedData.registrationNumber.toUpperCase() !== beforeData.registrationNumber
    ) {
      const existingReg = await db
        .collection(COLLECTIONS.BUSES)
        .where('registrationNumber', '==', validatedData.registrationNumber.toUpperCase())
        .limit(1)
        .get();

      if (!existingReg.empty && existingReg.docs[0].id !== busId) {
        throw new AppError(
          `Bus with registration number '${validatedData.registrationNumber}' already exists`,
          409,
          'DUPLICATE_REGISTRATION'
        );
      }
    }

    const updates: Partial<Bus> = {
 ...Object.fromEntries(
  Object.entries(validatedData).filter(([, value]) => value !== null && value !== undefined)
),

  ...(validatedData.driverId != null
    ? { driverId: validatedData.driverId }
    : {}),

  ...(validatedData.gpsDeviceId != null
    ? { gpsDeviceId: validatedData.gpsDeviceId }
    : {}),

  ...(validatedData.currentRouteId != null
    ? { currentRouteId: validatedData.currentRouteId }
    : {}),

  ...(validatedData.currentTripId != null
    ? { currentTripId: validatedData.currentTripId }
    : {}),

  ...(validatedData.registrationNumber
    ? { registrationNumber: validatedData.registrationNumber.toUpperCase() }
    : {}),

  updatedAt: new Date().toISOString(),
};
    await db.runTransaction(async tx => {
      const current = await tx.get(busRef);
      if (!current.exists) throw new AppError('Bus not found.', 404, 'BUS_NOT_FOUND');
      const protectedFields = ['driverId', 'gpsDeviceId', 'currentRouteId', 'currentTripId', 'status'];
      if (['mobile_gps', 'esp32'].includes(current.get('trackingSource')) && current.get('currentTripId') &&
          protectedFields.some(key => key in updates && updates[key as keyof typeof updates] !== current.get(key))) {
        throw new AppError('End the active tracked trip first.', 409, 'ACTIVE_TRIP');
      }
      if (['mobile_gps', 'esp32'].includes(current.get('trackingSource')) && 'currentTripId' in updates && updates.currentTripId !== current.get('currentTripId')) {
        throw new AppError('Use trip lifecycle controls.', 409, 'INVALID_TRIP_STATUS');
      }
      tx.update(busRef, updates);
    });

    const updatedDoc = (await busRef.get()).data() as Bus;

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'bus.updated',
      affectedCollection: COLLECTIONS.BUSES,
      affectedDocId: busId,
      before: beforeData as unknown as Record<string, unknown>,
      after: updatedDoc as unknown as Record<string, unknown>,
      ipAddress: req.ip,
    });

    res.json(successResponse(updatedDoc, 'Bus updated successfully'));
  })
);

/**
 * DELETE /api/v1/buses/:busId
 * Deactivate bus (admin only, soft delete setting status to 'decommissioned').
 */
router.delete(
  '/:busId',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { busId } = req.params;
    const busRef = db.collection(COLLECTIONS.BUSES).doc(busId);
    const busSnap = await busRef.get();

    if (!busSnap.exists) {
      throw new AppError(`Bus with ID '${busId}' not found`, 404, 'BUS_NOT_FOUND');
    }

    const beforeData = busSnap.data() as Bus;
    const updates = {
      status: 'decommissioned' as const,
      updatedAt: new Date().toISOString(),
    };

    await db.runTransaction(async tx => {
      const current = await tx.get(busRef);
      if (['mobile_gps', 'esp32'].includes(current.get('trackingSource')) && current.get('currentTripId')) throw new AppError('End the active tracked trip first.', 409, 'ACTIVE_TRIP');
      tx.update(busRef, updates);
    });

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'bus.deleted',
      affectedCollection: COLLECTIONS.BUSES,
      affectedDocId: busId,
      before: beforeData as unknown as Record<string, unknown>,
      after: { ...beforeData, ...updates },
      ipAddress: req.ip,
    });

    res.json(successResponse({ busId, status: 'decommissioned' }, 'Bus deactivated successfully'));
  })
);

export default router;
