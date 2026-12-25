import { Router, Request, Response } from 'express';
import { db, rtdb } from '../config/firebase';
import { verifyDeviceToken } from '../middleware/auth';
import { telemetryLimiter } from '../middleware/rateLimiter';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { successResponse } from '../utils/responseHelpers';
import { telemetryPayloadSchema } from '../validation/telemetrySchemas';
import { provisionedDeviceMode } from '../utils/deviceCredentials';
import { allowedSimulation } from '../utils/transitLocations';
import {
  COLLECTIONS,
  RTDB_PATHS,
  LiveLocation,
} from '@captain-campus/shared_types';

const router = Router();

/**
 * POST /api/v1/telemetry/location
 * Ingest real-time GPS coordinates from tracking device or driver mobile app.
 * Requires device token authorization and rate limiting.
 * Writes to Firebase RTDB at liveLocations/{busId}.
 */
router.post(
  '/location',
  verifyDeviceToken,
  telemetryLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    // 1. Validate payload schema with Zod
    const validatedData = telemetryPayloadSchema.parse(req.body);

    const busId = validatedData.busId;
    const deviceId = req.deviceId;
    if (validatedData.source === 'simulator' &&
        (!(await allowedSimulation()) || (req.provisionedDevice && !req.simulationDevice))) {
      throw new AppError('Simulation is disabled in this environment.', 403, 'SIMULATION_DISABLED');
    }
    if (req.simulationDevice && validatedData.source !== 'simulator') {
      throw new AppError('Simulator telemetry must be labelled as simulation.', 403, 'INVALID_DEVICE_SOURCE');
    }
    if (req.registeredDeviceBusId && req.registeredDeviceBusId !== busId) {
      throw new AppError('GPS device is not assigned to this bus', 403, 'DEVICE_BUS_MISMATCH');
    }

    // 2. Verify bus exists in Firestore
    const busDoc = await db.collection(COLLECTIONS.BUSES).doc(busId).get();
    if (!busDoc.exists) {
      throw new AppError(`Bus with ID '${busId}' not found`, 404, 'BUS_NOT_FOUND');
    }

    const busData = busDoc.data();
    if (busData?.trackingSource === 'mobile_gps' || busData?.trackingSource === 'unconfigured' ||
        validatedData.source === 'phone_gps') {
      throw new AppError('This tracking source is not authorized.', 403, 'INVALID_DEVICE_SOURCE');
    }
    if (busData?.trackingSource === 'esp32' && (!req.registeredDeviceBusId || busData.gpsDeviceId !== deviceId ||
        req.registeredDeviceType !== 'esp32' || !['esp32', 'gps_device'].includes(validatedData.source))) {
      throw new AppError('This bus requires its registered GPS device.', 403, 'DEVICE_BUS_MISMATCH');
    }
    if (busData?.gpsCredentialMode === provisionedDeviceMode &&
        (!req.provisionedDevice || busData.gpsDeviceId !== deviceId)) {
      throw new AppError('This bus requires its assigned GPS credential.', 403, 'DEVICE_BUS_MISMATCH');
    }

    // 3. Verify device assignment if gpsDeviceId is set on the bus and deviceId is provided
    if (
      deviceId &&
      deviceId !== 'device_secret_auth' &&
      busData?.gpsDeviceId &&
      busData.gpsDeviceId !== deviceId
    ) {
      throw new AppError(
        `Device '${deviceId}' is not assigned to bus '${busId}'`,
        403,
        'DEVICE_BUS_MISMATCH'
      );
    }

    // 4. Construct LiveLocation record
    const serverTimestamp = Date.now();
    const active = await db.collection(COLLECTIONS.TRIPS)
      .where('busId', '==', busId).where('status', '==', 'in_progress').limit(2).get();
    const activeTripId = active.size === 1 ? active.docs[0].id : undefined;
    const liveLocationRecord: LiveLocation = {
      busId,
      ...(activeTripId ? { tripId: activeTripId } : {}),
      latitude: validatedData.latitude,
      longitude: validatedData.longitude,
      ...(validatedData.speed !== undefined ? { speed: validatedData.speed } : {}),
      ...(validatedData.heading !== undefined ? { heading: validatedData.heading } : {}),
      ...(validatedData.accuracy !== undefined ? { accuracy: validatedData.accuracy } : {}),
      ...(validatedData.altitude !== undefined ? { altitude: validatedData.altitude } : {}),
      source: validatedData.source,
      ...(deviceId ? { deviceId } : {}),
      timestamp: validatedData.timestamp,
      serverTimestamp,
    };

    // 5. Write to Firebase RTDB at liveLocations/{busId}
    const accepted = await rtdb.ref(RTDB_PATHS.BUS_LOCATION(busId)).transaction((current) =>
      typeof current?.timestamp === 'number' && current.timestamp >= liveLocationRecord.timestamp
        ? undefined : liveLocationRecord, undefined, false);
    if (!accepted.committed) throw new AppError('A newer location is already recorded for this bus.', 409, 'OUT_OF_ORDER_TELEMETRY');

    // 6. Update device lastSeenAt in Firestore if deviceId is known
    if (deviceId && req.registeredDeviceBusId && (req.registeredDeviceLastSeenAt ?? 0) <= serverTimestamp - 30_000) {
      const ref = db.collection(COLLECTIONS.GPS_DEVICES).doc(deviceId);
      await db.runTransaction(async (tx) => {
        const snapshot = await tx.get(ref);
        if (snapshot.get('status') === 'active' && snapshot.get('assignedBusId') === busId &&
            (snapshot.get('lastSeenAt') ?? 0) <= serverTimestamp - 30_000) {
          tx.update(ref, { lastSeenAt: serverTimestamp, updatedAt: new Date().toISOString() });
        }
      }).catch(() => console.warn('Failed to update GPS device lastSeenAt'));
    }

    res.json(successResponse({ recorded: true, busId, serverTimestamp }, 'Location telemetry received'));
  })
);

export default router;
