import { Router } from 'express';
import { z } from 'zod';
import { COLLECTIONS, RTDB_PATHS } from '@captain-campus/shared_types';
import { db, rtdb } from '../config/firebase';
import { verifyFirebaseToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/rbac';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { deviceHeartbeat, deviceTokenHash, gpsCredentialCollection, mintDeviceToken, provisionedDeviceMode } from '../utils/deviceCredentials';
import { successResponse } from '../utils/responseHelpers';
import { documentId } from './boarding';
import { getTransitSettings } from './settings';

const fields = z.object({
  displayName: z.string().trim().min(1).max(100),
  deviceType: z.enum(['esp32', 'android_phone', 'dedicated_tracker', 'simulator']),
  assignedBusId: documentId.nullable(),
  firmwareVersion: z.string().trim().max(80),
  reportingIntervalSeconds: z.number().int().min(1).max(3600),
  enabled: z.boolean(),
}).strict();
const createSchema = fields.extend({ deviceId: documentId.refine((id) => id !== 'device_secret_auth') });
const router = Router();
const devices = () => db.collection(COLLECTIONS.GPS_DEVICES);
const bus = (id: string) => db.collection(COLLECTIONS.BUSES).doc(id);
router.use(verifyFirebaseToken, requireAdmin);

router.get('/', asyncHandler(async (_req, res) => {
  const [snapshot, { staleGpsThresholdSeconds }, locations] = await Promise.all([devices().get(), getTransitSettings(),
    rtdb.ref(RTDB_PATHS.LIVE_LOCATIONS).once('value').catch(() => null)]);
  const now = Date.now();
  res.set('Cache-Control', 'no-store').json(successResponse(snapshot.docs.map((doc) => {
    const device = doc.data();
    const enabled = device.status === 'active';
    const lastSeenAt = deviceHeartbeat(doc, locations?.val() ?? {});
    return {
      deviceId: doc.id, displayName: device.displayName ?? doc.id, deviceType: device.deviceType,
      assignedBusId: device.assignedBusId ?? null, firmwareVersion: device.firmwareVersion ?? '',
      reportingIntervalSeconds: device.reportingIntervalSeconds ?? null, enabled, lastSeenAt,
      connectivity: !enabled ? 'disabled' : lastSeenAt === null ? 'unavailable'
        : now - lastSeenAt > staleGpsThresholdSeconds * 1000 ? 'stale' : 'fresh',
    };
  })));
}));

async function writeDevice(id: string, values: Partial<z.infer<typeof fields>>, token?: string) {
  await db.runTransaction(async (tx) => {
    const ref = devices().doc(id);
    const snapshot = await tx.get(ref);
    if (token && snapshot.exists) throw new AppError('This device ID is already registered.', 409, 'DEVICE_EXISTS');
    if (!token && !snapshot.exists) throw new AppError('GPS device not found.', 404, 'DEVICE_NOT_FOUND');
    const previous = snapshot.data();
    const oldBusId: string | null = previous?.assignedBusId ?? null;
    const nextBusId = values.assignedBusId === undefined ? oldBusId : values.assignedBusId;
    const nextBus = nextBusId ? await tx.get(bus(nextBusId)) : null;
    const oldBus = oldBusId && oldBusId !== nextBusId ? await tx.get(bus(oldBusId)) : null;
    if (nextBus && (!nextBus.exists || nextBus.get('status') === 'decommissioned')) {
      throw new AppError('Select an existing bus in service.', 400, 'INVALID_DEVICE_BUS');
    }
    if ((nextBus?.get('trackingSource') === 'mobile_gps' && nextBus.get('currentTripId')) ||
        (oldBus?.get('trackingSource') === 'mobile_gps' && oldBus.get('currentTripId'))) {
      throw new AppError('End the active mobile trip first.', 409, 'ACTIVE_TRIP');
    }
    const changesAssignment = oldBusId !== nextBusId || (values.deviceType !== undefined && values.deviceType !== previous?.deviceType);
    if (changesAssignment && [oldBus, nextBus].some(snapshot => snapshot?.get('trackingSource') === 'esp32' && snapshot.get('currentTripId'))) {
      throw new AppError('End the active ESP32 trip first.', 409, 'ACTIVE_TRIP');
    }
    if (nextBus?.get('gpsDeviceId') && nextBus.get('gpsDeviceId') !== id) {
      throw new AppError('This bus already has a GPS device.', 409, 'BUS_DEVICE_EXISTS');
    }
    const { enabled, ...metadata } = values;
    const at = new Date().toISOString();
    const credentialMode = token ? provisionedDeviceMode : previous?.credentialMode;
    tx.set(ref, {
      ...metadata, deviceId: id, updatedAt: at,
      ...(enabled !== undefined ? { status: enabled ? 'active' : 'inactive' } : {}),
      ...(oldBusId !== nextBusId || (enabled !== undefined && enabled !== (previous?.status === 'active'))
        ? { lastSeenAt: null } : {}),
      ...(token ? { createdAt: at, credentialMode: provisionedDeviceMode } : {}),
    }, { merge: true });
    if (oldBus?.exists && oldBus.get('gpsDeviceId') === id) {
      tx.update(oldBus.ref, { gpsDeviceId: null, gpsCredentialMode: credentialMode ?? null });
    }
    if (nextBus) tx.update(nextBus.ref, { gpsDeviceId: id, gpsCredentialMode: credentialMode ?? null });
    if (token) tx.create(db.collection(gpsCredentialCollection).doc(id), { tokenHash: deviceTokenHash(token) });
  });
}

router.post('/', asyncHandler(async (req, res) => {
  const { deviceId, ...values } = createSchema.parse(req.body);
  const token = mintDeviceToken();
  await writeDevice(deviceId, values, token);
  res.set('Cache-Control', 'no-store').status(201).json(successResponse({ deviceId, provisioningToken: token }));
}));
router.patch('/:deviceId', asyncHandler(async (req, res) => {
  const deviceId = documentId.parse(req.params.deviceId);
  const values = fields.partial().refine((value) => Object.keys(value).length > 0, 'Provide a device update.').parse(req.body);
  await writeDevice(deviceId, values);
  res.json(successResponse({ deviceId }));
}));

export default router;
