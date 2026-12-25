import type * as FirebaseFirestore from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import type { DataSnapshot } from 'firebase-admin/database';
import { randomUUID } from 'node:crypto';
import { db, rtdb } from '../config/firebase';
import { COLLECTIONS, LiveLocation } from '@captain-campus/shared_types';
import { AppError } from '../middleware/errorHandler';
import { matchesDeviceHash } from '../utils/deviceCredentials';

export const trackingCollection = 'driverTracking';
export const mobileTrackingPath = 'privateMobileTracking';
export const trackingRef = (driverId: string) => db.collection(trackingCollection).doc(driverId);
export const mobileTrackingRef = (driverId: string) => rtdb.ref(`${mobileTrackingPath}/${driverId}`);
export const leaseMs = 60_000;
export const deleted = () => FieldValue.delete();
export const deny = (message = 'Driver tracking authorization is unavailable.') => new AppError(message, 403, 'DRIVER_TRACKING_DENIED');

export interface MobileSession {
  id: string; uid: string; busId: string; tripId: string; startedAt: number; expiresAt: number;
}
export interface MobileState {
  generation: number; installationId?: string; installationHash?: string; session?: MobileSession;
  location?: LiveLocation; interruption?: string; heartbeatTimestamp?: number; lastHeartbeatAt?: number;
}
interface Activation { installationId: string; installationHash: string; session: MobileSession }
export const transitionConflict = () => new AppError('Tracking authorization changed; refresh the trip state.', 409, 'TRACKING_VERSION_CHANGED');

export function auditTracking(tx: FirebaseFirestore.Transaction, actorId: string, action: string, affectedDocId: string, affectedCollection: string = COLLECTIONS.DRIVERS) {
  const logId = randomUUID();
  tx.create(db.collection(COLLECTIONS.AUDIT_LOGS).doc(logId), { logId, actorId, action,
    affectedCollection, affectedDocId, timestamp: new Date().toISOString() });
}

// Firestore stores permanent pairing and lifecycle metadata. A durable generation fences RTDB.
export function stopTracking(tx: FirebaseFirestore.Transaction, driverId: string, reason: string) {
  tx.set(trackingRef(driverId), { session: deleted(), location: deleted(), interruption: reason, trackingVersion: randomUUID() }, { merge: true });
}

export function assertInstallation(state: FirebaseFirestore.DocumentData | MobileState | undefined, installationId: string, proof: string) {
  if (!state || state.installationId !== installationId || !matchesDeviceHash(proof, state.installationHash)) throw deny();
}

// Each transaction returns the unchanged value on a rejected speculative callback. RTDB then
// compares it with the server value, including a cold client's initial null, before accepting it.
export async function mutateMobile<T>(driverId: string, mutate: (current: MobileState | null) => { next: MobileState; result: T }): Promise<T> {
  let output: T | undefined;
  let failure: unknown;
  const transaction = await mobileTrackingRef(driverId).transaction(current => {
    try {
      const value = mutate(current as MobileState | null);
      output = value.result; failure = undefined;
      return value.next;
    } catch (error) {
      failure = error; output = undefined;
      return current;
    }
  }, undefined, false);
  if (failure) throw failure;
  if (!transaction.committed || output === undefined) throw transitionConflict();
  return output;
}

export async function getMobileState(driverId: string): Promise<MobileState | null> {
  return (await mobileTrackingRef(driverId).once('value')).val();
}

// External database writes never occur inside a Firestore transaction callback. Reserve a
// monotonically increasing generation, close RTDB first, commit permanent state, then activate
// only that generation. Any newer transition prevents an older callback from reactivating it.
export async function withTrackingTransition<T>(driverId: string, reason: string,
  validate: (tx: FirebaseFirestore.Transaction, state: FirebaseFirestore.DocumentSnapshot) => Promise<unknown>,
  commit: (tx: FirebaseFirestore.Transaction, state: FirebaseFirestore.DocumentSnapshot) => Promise<{ result: T; activation?: Activation }>,
  supersede = false): Promise<T> {
  const ref = trackingRef(driverId);
  const generation = await db.runTransaction(async tx => {
    const state = await tx.get(ref);
    await validate(tx, state);
    const pending = state.get('pendingTransition');
    if (pending && !supersede && pending.startedAt > Date.now() - 30_000) throw transitionConflict();
    const generation = Number(state.get('generation') ?? 0) + 1;
    tx.set(ref, { generation, pendingTransition: { generation, startedAt: Date.now() } }, { merge: true });
    return generation;
  });
  // The closed gate is the linearization point for revocation, stop and replacement.
  await mutateMobile(driverId, current => {
    if ((current?.generation ?? 0) >= generation) throw transitionConflict();
    return { next: { generation, interruption: reason }, result: true };
  });
  invalidateMobileProjection(driverId, generation);
  try {
    const outcome = await db.runTransaction(async tx => {
      const state = await tx.get(ref);
      if (state.get('pendingTransition.generation') !== generation) throw transitionConflict();
      return commit(tx, state);
    });
    if (outcome.activation) {
      await mutateMobile(driverId, current => {
        if (current?.generation !== generation || current.session) throw transitionConflict();
        return { next: { generation, ...outcome.activation! }, result: true };
      });
    }
    return outcome.result;
  } finally {
    // A crashed worker leaves a closed gate or a committed session; a later validated
    // transition can supersede after 30 seconds. Emergency revocation can supersede immediately.
    await db.runTransaction(async tx => {
      const state = await tx.get(ref);
      if (state.get('pendingTransition.generation') === generation) tx.update(ref, { pendingTransition: deleted() });
    });
  }
}

function authorizedMobileSession(state: MobileState | undefined, uid: string, installationId: string,
  proof: string, sessionId: string, busId: string, tripId: string | undefined, now: number): MobileSession {
  assertInstallation(state, installationId, proof);
  const session = state?.session;
  if (!session || session.uid !== uid || session.id !== sessionId || session.busId !== busId ||
      session.tripId !== tripId || session.expiresAt <= now) throw deny();
  return session;
}

export function acceptMobileSample(state: MobileState | undefined, uid: string, installationId: string,
  proof: string, sessionId: string, location: LiveLocation, now: number): LiveLocation {
  const session = authorizedMobileSession(state, uid, installationId, proof, sessionId, location.busId, location.tripId, now);
  if (location.timestamp < session.startedAt ||
      location.timestamp < now - 30_000 || location.timestamp > now + 5_000) throw deny();
  if (state?.location && state.location.timestamp >= location.timestamp) throw new AppError('Location is out of order.', 409, 'OUT_OF_ORDER_TELEMETRY');
  return { ...location, source: 'phone_gps', serverTimestamp: now };
}

// Renew the existing fenced lease without manufacturing a GPS fix or changing its freshness.
export async function renewMobileLease(uid: string, installationId: string, proof: string, sessionId: string,
  busId: string, tripId: string, timestamp: number) {
  return mutateMobile(uid, current => {
    const now = Date.now();
    const session = authorizedMobileSession(current ?? undefined, uid, installationId, proof, sessionId, busId, tripId, now);
    if (timestamp < session.startedAt || timestamp < now - 30_000 || timestamp > now + 5_000) throw deny();
    if (current?.heartbeatTimestamp !== undefined && timestamp <= current.heartbeatTimestamp) {
      throw new AppError('Heartbeat is out of order.', 409, 'OUT_OF_ORDER_HEARTBEAT');
    }
    const expiresAt = now + leaseMs;
    return { next: { ...current!, session: { ...session, expiresAt }, heartbeatTimestamp: timestamp, lastHeartbeatAt: now },
      result: { renewed: true, expiresAt } };
  });
}

const telemetryStats = { submissions: 0, accepted: 0, callbacks: 0, proposedBytes: 0 };
export function mobileTelemetryStats() { return { ...telemetryStats }; }

export async function recordMobileSample(uid: string, installationId: string, proof: string, sessionId: string, data: LiveLocation) {
  telemetryStats.submissions++;
  const result = await mutateMobile(uid, current => {
    telemetryStats.callbacks++;
    const now = Date.now();
    const location = acceptMobileSample(current ?? undefined, uid, installationId, proof, sessionId, data, now);
    const expiresAt = now + leaseMs;
    const next = { ...current!, location, session: { ...current!.session!, expiresAt } };
    telemetryStats.proposedBytes += Buffer.byteLength(JSON.stringify(next));
    return { next, result: { recorded: true, busId: data.busId, serverTimestamp: now, expiresAt } };
  });
  telemetryStats.accepted++;
  return result;
}

// Shared process-local listener, storing only public sample and lease fields; never used
// to authorize writes. Direct reads remain the fallback for isolated tests/initialization.
type MobileProjection = { session: Pick<MobileSession, 'busId' | 'tripId' | 'expiresAt'>; location: LiveLocation; generation: number };
const projections = new Map<string, MobileProjection>();
const projectionFences = new Map<string, number>();
let feedReady = false;
let feedStarted = false;
let feedConnected = false;
export function invalidateMobileProjection(driverId: string, generation: number) {
  if (!feedStarted) return;
  projectionFences.set(driverId, Math.max(projectionFences.get(driverId) ?? 0, generation));
  if ((projections.get(driverId)?.generation ?? 0) < generation) projections.delete(driverId);
}
export function startMobileProjectionFeed() {
  feedStarted = true;
  const root = rtdb.ref(mobileTrackingPath);
  const connected = rtdb.ref('.info/connected');
  const change = (snapshot: DataSnapshot) => {
    const state = snapshot.val() as MobileState | null;
    if (!snapshot.key) return;
    const id = snapshot.key;
    if (state && state.generation < (projectionFences.get(id) ?? 0)) return;
    if (state) projectionFences.set(id, state.generation);
    if (state?.session && state.location) {
      const { busId, tripId, expiresAt } = state.session;
      projections.set(id, { generation: state.generation, session: { busId, tripId, expiresAt }, location: state.location });
    } else projections.delete(id);
  };
  const clear = () => { feedReady = false; projections.clear(); };
  const remove = (snapshot: DataSnapshot) => { if (snapshot.key) projections.delete(snapshot.key); };
  const connection = (snapshot: DataSnapshot) => { feedConnected = snapshot.val() === true; if (!feedConnected) clear(); };
  const ready = (snapshot: DataSnapshot) => {
    if (!feedReady) { projections.clear(); snapshot.forEach(child => { change(child); }); }
    feedReady = true;
  };
  root.on('child_added', change, clear); root.on('child_changed', change, clear); root.on('child_removed', remove, clear);
  root.on('value', ready, clear); connected.on('value', connection, clear);
  return () => { root.off('child_added', change); root.off('child_changed', change); root.off('child_removed', remove); root.off('value', ready); connected.off('value', connection); clear(); projectionFences.clear(); feedStarted = feedConnected = false; };
}

// Only public location data is exposed. Mobile mode never falls back to old hardware samples.
export async function mergeMobileLocations(locations: Record<string, LiveLocation>, buses: readonly FirebaseFirestore.DocumentSnapshot[],
  now = Date.now(), cacheOnly = false): Promise<Record<string, LiveLocation>> {
  const result = { ...locations };
  for (const bus of buses) {
    const source = bus.get('trackingSource');
    if (source === 'mobile_gps' || source === 'unconfigured' ||
        (source === 'esp32' && !['esp32', 'gps_device'].includes(result[bus.id]?.source))) delete result[bus.id];
  }
  const assigned = buses.filter(bus => bus.get('trackingSource') === 'mobile_gps' && typeof bus.get('driverId') === 'string' && bus.get('driverId'));
  const states = await Promise.all(assigned.map(bus => {
    const id = bus.get('driverId');
    if (feedStarted && !feedConnected) return undefined;
    return feedReady ? projections.get(id) : cacheOnly ? undefined : getMobileState(id);
  }));
  assigned.forEach((bus, index) => {
    const state = states[index];
    if (state && state.generation >= (projectionFences.get(bus.get('driverId')) ?? 0) && state.session?.busId === bus.id && state.session.tripId === bus.get('currentTripId') &&
        state.session.expiresAt > now && state.location?.source === 'phone_gps') result[bus.id] = state.location;
  });
  return result;
}
