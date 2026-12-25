import type * as FirebaseFirestore from 'firebase-admin/firestore';
import { staging } from '../config/pilot';
import { Router, Request } from 'express';
import { randomUUID, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { auth, db } from '../config/firebase';
import { COLLECTIONS, LiveLocation } from '@captain-campus/shared_types';
import { verifyFirebaseToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/rbac';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { successResponse } from '../utils/responseHelpers';
import { deviceTokenHash, matchesDeviceHash, mintDeviceToken } from '../utils/deviceCredentials';
import { documentId } from './boarding';
import { telemetryPayloadSchema } from '../validation/telemetrySchemas';
import { assertInstallation, auditTracking, deleted, deny, leaseMs, stopTracking, trackingRef, getMobileState, recordMobileSample, renewMobileLease, withTrackingTransition } from '../services/driverTracking';
import rateLimit from 'express-rate-limit';

export const driverAdminRouter = Router();
export const driverRouter = Router();
export const trackingSourceRouter = Router();
const driverRef = (id: string) => db.collection(COLLECTIONS.DRIVERS).doc(id);
const userRef = (id: string) => db.collection(COLLECTIONS.USERS).doc(id);
const busRef = (id: string) => db.collection(COLLECTIONS.BUSES).doc(id);
const tripRef = (id: string) => db.collection(COLLECTIONS.TRIPS).doc(id);
const installation = z.object({ installationId: documentId, installationProof: z.string().min(32).max(128) });
const readiness = installation.extend({ gpsReady: z.literal(true), locationPermission: z.literal(true), consent: z.literal(true) });
const pairRate = rateLimit({ windowMs: 60_000, max: 10, keyGenerator: req => req.user!.uid });
const mobileRate = rateLimit({ windowMs: 60_000, max: 30, keyGenerator: req => req.user!.uid });

// Driver accounts use the existing driver ID as Firebase UID. No existing Auth account is adopted.
trackingSourceRouter.patch('/:busId/tracking-source', verifyFirebaseToken, requireAdmin, asyncHandler(async (req, res) => {
  const id = documentId.parse(req.params.busId);
  const { trackingSource } = z.object({ trackingSource: z.enum(['unconfigured', 'esp32', 'mobile_gps']) }).strict().parse(req.body);
  await db.runTransaction(async tx => {
    const bus = await tx.get(busRef(id));
    if (!bus.exists) throw new AppError('Bus not found.', 404, 'BUS_NOT_FOUND');
    if (bus.get('currentTripId')) throw new AppError('End the active trip first.', 409, 'ACTIVE_TRIP');
    const active = await tx.get(db.collection(COLLECTIONS.TRIPS).where('busId', '==', id).where('status', '==', 'in_progress').limit(1));
    if (!active.empty) throw new AppError('End the active trip first.', 409, 'ACTIVE_TRIP');
    if (trackingSource === 'esp32') {
      const deviceId = bus.get('gpsDeviceId');
      if (typeof deviceId !== 'string' || !deviceId) throw deny('Assign an ESP32 device first.');
      const device = await tx.get(db.collection(COLLECTIONS.GPS_DEVICES).doc(deviceId));
      if (device.get('deviceType') !== 'esp32' || device.get('assignedBusId') !== id || device.get('status') !== 'active') {
        throw deny('Assign an enabled registered ESP32 device first.');
      }
    }
    tx.update(bus.ref, { trackingSource });
    auditTracking(tx, req.user!.uid, 'bus.tracking_source_changed', id, COLLECTIONS.BUSES);
  });
  res.json(successResponse({ busId: id, trackingSource }));
}));

driverAdminRouter.post('/:driverId/account', verifyFirebaseToken, requireAdmin, asyncHandler(async (req, res) => {
  const id = documentId.parse(req.params.driverId);
  const { email, password } = z.object({ email: z.string().email().max(254), password: z.string().min(12).max(128) }).strict().parse(req.body);
  if (staging && !/^[a-z0-9._+-]+@example\.test$/i.test(email)) throw deny();
  const record = await driverRef(id).get();
  if (!record.exists || record.get('authUid') || record.get('status') !== 'active') throw deny('Select an active driver without an account.');
  await auth.createUser({ uid: id, email, password, disabled: true });
  // An interrupted provisioning attempt leaves a disabled account for administrator recovery.
  await db.runTransaction(async tx => {
    const [driver, user] = await Promise.all([tx.get(driverRef(id)), tx.get(userRef(id))]);
    if (!driver.exists || driver.get('status') !== 'active' || driver.get('authUid') || user.exists) throw deny();
    const now = new Date().toISOString();
    tx.create(userRef(id), { userId: id, role: 'driver', status: 'active', name: driver.get('name'), email, createdAt: now, updatedAt: now });
    tx.update(driver.ref, { authUid: id, email, updatedAt: now });
    auditTracking(tx, req.user!.uid, 'driver.account_created', id);
  });
  await auth.updateUser(id, { disabled: false });
  res.status(201).json(successResponse({ driverId: id, authUid: id }));
}));

driverAdminRouter.get('/:driverId/tracking', verifyFirebaseToken, requireAdmin, asyncHandler(async (req, res) => {
  const id = documentId.parse(req.params.driverId);
  const [driver, state, mobile] = await Promise.all([driverRef(id).get(), trackingRef(id).get(), getMobileState(id)]);
  if (!driver.exists) throw new AppError('Driver not found.', 404, 'DRIVER_NOT_FOUND');
  const data = state.data();
  res.set('Cache-Control', 'no-store').json(successResponse({ driverId: id, accountCreated: driver.get('authUid') === id,
    paired: Boolean(data?.installationId), installationId: data?.installationId ?? null,
    tracking: Boolean(mobile?.session && mobile.session.expiresAt > Date.now()),
    expiresAt: mobile?.session?.expiresAt ?? null, lastSeenAt: mobile?.location?.serverTimestamp ?? null, lastHeartbeatAt: mobile?.lastHeartbeatAt ?? null, interruption: mobile?.interruption ?? data?.interruption ?? null }));
}));

driverAdminRouter.post('/:driverId/pairing', verifyFirebaseToken, requireAdmin, asyncHandler(async (req, res) => {
  const id = documentId.parse(req.params.driverId);
  const code = randomBytes(12).toString('base64url');
  const expiresAt = Date.now() + 300_000;
  await db.runTransaction(async tx => {
    const [driver, state] = await Promise.all([tx.get(driverRef(id)), tx.get(trackingRef(id))]);
    if (driver.get('authUid') !== id || driver.get('status') !== 'active' || state.get('installationId') || state.get('pendingTransition')) throw deny('Revoke the previous installation before pairing.');
    tx.set(state.ref, { pairing: { hash: deviceTokenHash(code), expiresAt, attempts: 0 } }, { merge: true });
    auditTracking(tx, req.user!.uid, 'driver.pairing_issued', id);
  });
  res.set('Cache-Control', 'no-store').status(201).json(successResponse({ code, expiresAt }));
}));

async function revoke(req: Request, reason: string, suspend: boolean) {
  const id = documentId.parse(req.params.driverId);
  await withTrackingTransition(id, reason, async tx => {
    if ((await tx.get(driverRef(id))).get('authUid') !== id) throw deny();
  }, async tx => {
    const driver = await tx.get(driverRef(id));
    if (driver.get('authUid') !== id) throw deny();
    stopTracking(tx, id, reason);
    tx.set(trackingRef(id), { pairing: deleted(), installationId: deleted(), installationHash: deleted() }, { merge: true });
    if (suspend) {
      tx.update(driver.ref, { status: 'suspended' });
      tx.update(userRef(id), { status: 'suspended' });
    }
    auditTracking(tx, req.user!.uid, suspend ? 'driver.account_suspended' : 'driver.installation_revoked', id);
    return { result: true };
  }, true);
  if (suspend) {
    await auth.updateUser(id, { disabled: true });
    await auth.revokeRefreshTokens(id);
  }
  return { driverId: id, revoked: true };
}
driverAdminRouter.post('/:driverId/revoke', verifyFirebaseToken, requireAdmin, asyncHandler(async (req, res) => res.json(successResponse(await revoke(req, 'revoked', false)))));
driverAdminRouter.post('/:driverId/suspend', verifyFirebaseToken, requireAdmin, asyncHandler(async (req, res) => res.json(successResponse(await revoke(req, 'suspended', true)))));

// All driver endpoints verify token revocation. Regular endpoints also enforce an active linked profile.
driverRouter.use(asyncHandler(async (req, _res, next) => {
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
  const decoded = await auth.verifyIdToken(token, true);
  req.user = { uid: decoded.uid, email: decoded.email, decodedToken: decoded };
  next();
}));
async function linkedDriver(uid: string) {
  const [driver, user] = await Promise.all([driverRef(uid).get(), userRef(uid).get()]);
  if (driver.get('authUid') !== uid || driver.get('status') !== 'active' || user.get('role') !== 'driver' || user.get('status') !== 'active') throw deny();
  return driver;
}
driverRouter.get('/me', asyncHandler(async (req, res) => {
  const id = req.user!.uid;
  const driver = await linkedDriver(id);
  const [state, mobile] = await Promise.all([trackingRef(id).get().then(snapshot => snapshot.data()), getMobileState(id)]);
  const assigned = driver.get('currentBusId');
  const bus = typeof assigned === 'string' ? await busRef(assigned).get() : undefined;
  const ownBus = bus?.get('driverId') === id ? bus : undefined;
  const trips = ownBus ? await db.collection(COLLECTIONS.TRIPS).where('driverId', '==', id).get() : null;
  res.set('Cache-Control', 'no-store').json(successResponse({ driverId: id, name: driver.get('name'),
    bus: ownBus ? { busId: ownBus.id, busNumber: ownBus.get('busNumber'), trackingSource: ownBus.get('trackingSource') ?? 'legacy' } : null,
    trips: trips?.docs.filter(doc => doc.get('busId') === ownBus?.id).map(doc => doc.data()) ?? [],
    paired: Boolean(state?.installationId), installationId: state?.installationId ?? null, sessionId: mobile?.session?.id ?? null,
    trackingVersion: state?.trackingVersion ?? null, expiresAt: mobile?.session?.expiresAt ?? null, lastSeenAt: mobile?.location?.serverTimestamp ?? null, lastHeartbeatAt: mobile?.lastHeartbeatAt ?? null, interruption: mobile?.interruption ?? state?.interruption ?? null }));
}));
driverRouter.post('/pair', pairRate, asyncHandler(async (req, res) => {
  const id = req.user!.uid;
  const { code, installationId } = z.object({ code: z.string().min(1).max(128), installationId: documentId }).strict().parse(req.body);
  const proof = mintDeviceToken();
  const paired = await db.runTransaction(async tx => {
    const [driver, user, state] = await Promise.all([tx.get(driverRef(id)), tx.get(userRef(id)), tx.get(trackingRef(id))]);
    if (driver.get('authUid') !== id || driver.get('status') !== 'active' || user.get('role') !== 'driver' || user.get('status') !== 'active') throw deny();
    const pairing = state.get('pairing');
    if (state.get('pendingTransition') || !pairing || pairing.expiresAt <= Date.now() || pairing.attempts >= 5 || state.get('installationId')) return false;
    if (!matchesDeviceHash(code, pairing.hash)) {
      tx.update(state.ref, { 'pairing.attempts': pairing.attempts + 1 });
      return false;
    }
    tx.update(state.ref, { pairing: deleted(), installationId, installationHash: deviceTokenHash(proof) });
    auditTracking(tx, id, 'driver.paired', id);
    return true;
  });
  if (!paired) throw deny('Pairing code is invalid, expired or already used.');
  res.set('Cache-Control', 'no-store').json(successResponse({ installationId, installationProof: proof }));
}));

// Start or explicitly resume mobile sharing. All reads precede writes and retries recheck assignments.
for (const operation of ['start', 'resume'] as const) driverRouter.post(`/trips/:tripId/${operation}`, asyncHandler(async (req, res) => {
  if (staging && process.env.PILOT_GPS_ENABLED !== 'true') throw deny('Tracking is disabled for this pilot.');
  const id = req.user!.uid;
  const tripId = documentId.parse(req.params.tripId);
  const input = installation.extend({ gpsReady: z.boolean().optional(), locationPermission: z.boolean().optional(), consent: z.boolean().optional(), expectedVersion: z.guid().optional() }).strict().parse(req.body);
  const sessionId = randomUUID();
  const validate = async (tx: FirebaseFirestore.Transaction, state: FirebaseFirestore.DocumentSnapshot) => {
    const [driver, user, trip] = await Promise.all([tx.get(driverRef(id)), tx.get(userRef(id)), tx.get(tripRef(tripId))]);
    if (driver.get('authUid') !== id || driver.get('status') !== 'active' || user.get('role') !== 'driver' || user.get('status') !== 'active' || trip.get('driverId') !== id) throw deny();
    assertInstallation(state.data(), input.installationId, input.installationProof);
    const busId = trip.get('busId');
    if (typeof busId !== 'string' || driver.get('currentBusId') !== busId) throw deny();
    const bus = await tx.get(busRef(busId));
    if (bus.get('driverId') !== id || bus.get('status') !== 'active' || bus.get('currentRouteId') !== trip.get('routeId')) throw deny();
    const mobile = bus.get('trackingSource') === 'mobile_gps';
    if (operation === 'start') {
      const [busyBus, busyDriver] = await Promise.all([
        tx.get(db.collection(COLLECTIONS.TRIPS).where('busId', '==', busId).where('status', '==', 'in_progress').limit(1)),
        tx.get(db.collection(COLLECTIONS.TRIPS).where('driverId', '==', id).where('status', '==', 'in_progress').limit(1)),
      ]);
      if (!busyBus.empty || !busyDriver.empty) throw new AppError('Bus or driver is already on a trip.', 409, 'ACTIVE_TRIP');
    }
    if (mobile) readiness.parse(input);
    if (operation === 'resume' && (!input.expectedVersion || state.get('trackingVersion') !== input.expectedVersion)) {
      throw new AppError('Tracking authorization changed; refresh the trip state.', 409, 'TRACKING_VERSION_CHANGED');
    }
    if (operation === 'start' ? !['scheduled', 'delayed'].includes(trip.get('status')) || bus.get('currentTripId') || driver.get('currentTripId') :
        !mobile || trip.get('status') !== 'in_progress' || bus.get('currentTripId') !== tripId || driver.get('currentTripId') !== tripId) throw new AppError('Trip cannot be started or resumed.', 409, 'INVALID_TRIP_STATUS');
    return { driver, bus, trip, busId, mobile };
  };
  const result = await withTrackingTransition(id, operation, validate, async (tx, state) => {
    const { driver, bus, trip, busId, mobile } = await validate(tx, state);
    const now = Date.now();
    const stamp = new Date(now).toISOString();
    if (operation === 'start') {
      tx.update(trip.ref, { status: 'in_progress', actualStart: stamp, updatedAt: stamp });
      tx.update(bus.ref, { currentTripId: tripId, updatedAt: stamp });
      tx.update(driver.ref, { currentTripId: tripId, updatedAt: stamp });
    }
    if (mobile) tx.set(state.ref, { trackingVersion: sessionId, session: deleted(), location: deleted(), interruption: deleted() }, { merge: true });
    auditTracking(tx, id, operation === 'start' ? 'trip.started' : 'driver.tracking_resumed', tripId, COLLECTIONS.TRIPS);
    return { result: { tripId, status: 'in_progress', sessionId: mobile ? sessionId : null, trackingVersion: mobile ? sessionId : null, expiresAt: mobile ? now + leaseMs : null },
      ...(mobile ? { activation: { installationId: input.installationId, installationHash: state.get('installationHash') as string,
        session: { id: sessionId, uid: id, busId, tripId, startedAt: now, expiresAt: now + leaseMs } } } : {}) };
  });
  res.set('Cache-Control', 'no-store').json(successResponse(result));
}));

for (const action of ['end', 'emergency-stop'] as const) driverRouter.post(`/trips/:tripId/${action}`, asyncHandler(async (req, res) => {
  const uid = req.user!.uid;
  const id = documentId.parse(req.params.tripId);
  const input = installation.strict().parse(req.body);
  const validate = async (tx: FirebaseFirestore.Transaction, state: FirebaseFirestore.DocumentSnapshot) => {
    const [driver, user, trip] = await Promise.all([tx.get(driverRef(uid)), tx.get(userRef(uid)), tx.get(tripRef(id))]);
    if (driver.get('authUid') !== uid || driver.get('status') !== 'active' || user.get('role') !== 'driver' || user.get('status') !== 'active' ||
        trip.get('driverId') !== uid || trip.get('status') !== 'in_progress' || driver.get('currentTripId') !== id) throw deny();
    assertInstallation(state.data(), input.installationId, input.installationProof);
    const bus = await tx.get(busRef(trip.get('busId')));
    if (bus.get('driverId') !== uid || bus.get('currentTripId') !== id) throw deny();
    if (action === 'emergency-stop' && bus.get('trackingSource') !== 'mobile_gps') throw deny('Mobile tracking is not configured.');
    return { driver, trip, bus };
  };
  await withTrackingTransition(uid, action, validate, async (tx, state) => {
    const { driver, trip, bus } = await validate(tx, state);
    stopTracking(tx, uid, action);
    if (action === 'end') {
      const now = new Date().toISOString();
      tx.update(trip.ref, { status: 'completed', actualEnd: now, updatedAt: now });
      tx.update(bus.ref, { currentTripId: deleted(), updatedAt: now });
      tx.update(driver.ref, { currentTripId: deleted(), updatedAt: now });
    }
    auditTracking(tx, uid, action === 'end' ? 'trip.ended' : 'driver.emergency_stop', id, COLLECTIONS.TRIPS);
    return { result: true };
  }, true);
  res.json(successResponse({ tripId: id, status: action === 'end' ? 'completed' : 'in_progress', sharing: false }));
}));

driverRouter.post('/telemetry/heartbeat', mobileRate, asyncHandler(async (req, res) => {
  const { installationId, installationProof, sessionId, busId, tripId, timestamp } = readiness.extend({
    sessionId: z.guid(), busId: documentId, tripId: documentId, timestamp: z.number().int(),
  }).strict().parse(req.body);
  const result = await renewMobileLease(req.user!.uid, installationId, installationProof, sessionId, busId, tripId, timestamp);
  res.set('Cache-Control', 'no-store').json(successResponse(result));
}));

driverRouter.post('/telemetry/location', mobileRate, asyncHandler(async (req, res) => {
  const uid = req.user!.uid;
  const { installationId, installationProof, sessionId, ...payload } = installation.extend({ sessionId: z.guid() }).passthrough().parse(req.body);
  const data = telemetryPayloadSchema.extend({ source: z.literal('phone_gps'), tripId: documentId, accuracy: z.number().positive().max(100) }).strict().parse(payload);
  if (data.deviceId !== undefined) throw deny();
  const result = await recordMobileSample(uid, installationId, installationProof, sessionId, data as LiveLocation);
  res.json(successResponse(result));
}));
