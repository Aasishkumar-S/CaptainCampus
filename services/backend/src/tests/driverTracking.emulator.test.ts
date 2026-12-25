import express from 'express';
import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { resolve } from 'node:path';
import { closeFirebaseApp, firebaseApp, db, rtdb } from '../config/firebase';
import { assertTestFirebaseEnvironment, TEST_FIREBASE_HOSTS, TEST_FIREBASE_PROJECT } from '../config/testFirebase';
import api from '../routes';
import { errorHandler } from '../middleware/errorHandler';
import { trackingRef, mobileTrackingRef, getMobileState, withTrackingTransition, mobileTelemetryStats } from '../services/driverTracking';

jest.setTimeout(60_000);
const integration = process.env.CAPTAIN_CAMPUS_INTEGRATION === '1' ? describe : describe.skip;
integration('Driver authentication and authoritative tracking', () => {
  const unique = randomUUID();
  const driverId = `driver-${unique}`;
  const busId = `bus-${unique}`;
  const routeId = `route-${unique}`;
  let tripId = `trip-${unique}`;
  const secondTrip = `second-${unique}`;
  const installationId = `install-${unique}`;
  const password = 'synthetic-local-password';
  const email = `driver-${unique}@example.test`;
  let server: Server;
  let origin: string;
  let adminToken: string;
  let studentToken: string;
  let driverToken: string;
  let pairingCode: string;
  let proof: string;
  let sessionId: string;
  const credentials = () => ({ installationId, installationProof: proof });
  const ready = () => ({ ...credentials(), gpsReady: true, locationPermission: true, consent: true });
  const sample = (timestamp = Date.now()) => ({ ...credentials(), sessionId, busId, tripId, source: 'phone_gps', latitude: 10.1, longitude: 78.1, accuracy: 10, timestamp });
  async function account(address: string, role?: string) {
    const operation = role ? 'signUp' : 'signInWithPassword';
    const response = await fetch(`http://${TEST_FIREBASE_HOSTS.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:${operation}?key=demo`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: address, password, returnSecureToken: true }),
    });
    if (!response.ok) throw new Error(`Synthetic auth operation failed (${response.status})`);
    const data = await response.json() as { idToken: string; localId: string };
    if (role) await db.collection('users').doc(data.localId).set({ role, status: 'active' });
    return data.idToken;
  }
  async function request(path: string, token: string, method = 'GET', body?: unknown, headers?: Record<string, string>) {
    const response = await fetch(`${origin}/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}`, ...headers,
      ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: (await response.json() as { data?: any }).data };
  }
  beforeAll(async () => {
    assertTestFirebaseEnvironment();
    expect(firebaseApp.options.projectId).toBe(TEST_FIREBASE_PROJECT);
    adminToken = await account(`admin-${unique}@example.test`, 'admin');
    studentToken = await account(`student-${unique}@example.test`, 'student');
    const batch = db.batch();
    batch.set(db.collection('drivers').doc(driverId), { driverId, name: 'Synthetic driver', status: 'active', currentBusId: busId });
    batch.set(db.collection('buses').doc(busId), { busId, busNumber: 'SYNTHETIC', status: 'active', driverId, currentRouteId: routeId });
    for (const id of [tripId, secondTrip]) batch.set(db.collection('trips').doc(id), { tripId: id, driverId, busId, routeId, status: 'scheduled' });
    await batch.commit();
    const app = express(); app.use(express.json()); app.use('/api/v1', api); app.use(errorHandler);
    server = await new Promise<Server>(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { if (server) await new Promise<void>(resolve => server.close(() => resolve())); await closeFirebaseApp(); });

  it('provisions only through admin and restricts driver catalog access', async () => {
    const path = `/admin/drivers/${driverId}/account`;
    expect((await request(path, studentToken, 'POST', { email, password })).status).toBe(403);
    expect((await request(path, adminToken, 'POST', { email, password })).status).toBe(201);
    driverToken = await account(email);
    expect((await request('/driver/me', studentToken)).status).toBe(403);
    expect((await request('/buses', driverToken)).status).toBe(403);
    const own = await request('/driver/me', driverToken);
    expect(own.status).toBe(200);
    expect(own.data.bus.busId).toBe(busId);
    expect(own.data.trips.length).toBe(2);
    expect((await request(`/admin/buses/${busId}/tracking-source`, adminToken, 'PATCH', { trackingSource: 'mobile_gps' })).status).toBe(200);
  });
  it('expires pairing challenges and allows only one concurrent redemption', async () => {
    const path = `/admin/drivers/${driverId}/pairing`;
    const expired = await request(path, adminToken, 'POST');
    expect(expired.status).toBe(201);
    await trackingRef(driverId).update({ 'pairing.expiresAt': Date.now() - 1 });
    expect((await request('/driver/pair', driverToken, 'POST', { installationId, code: expired.data.code })).status).toBe(403);
    const locked = await request(path, adminToken, 'POST');
    expect(locked.status).toBe(201);
    for (let attempt = 0; attempt < 5; attempt++) expect((await request('/driver/pair', driverToken, 'POST', { installationId, code: 'invalid-code' })).status).toBe(403);
    expect((await trackingRef(driverId).get()).get('pairing.attempts')).toBe(5);
    expect((await request('/driver/pair', driverToken, 'POST', { installationId, code: locked.data.code })).status).toBe(403);
    const issued = await request(path, adminToken, 'POST');
    expect(issued.status).toBe(201); pairingCode = issued.data.code;
    const attempts = await Promise.all([1, 2].map(() => request('/driver/pair', driverToken, 'POST', { installationId, code: pairingCode })));
    expect(attempts.map(item => item.status).sort()).toEqual([200, 403]);
    proof = attempts.find(item => item.status === 200)!.data.installationProof;
    expect((await request(path, adminToken, 'POST')).status).toBe(403);
    const status = await request(`/admin/drivers/${driverId}/tracking`, adminToken);
    expect(status.status).toBe(200);
    expect(Object.keys(status.data)).not.toContain('installationHash');
  });
  it('requires readiness and serializes competing trip starts', async () => {
    expect((await request(`/driver/trips/${tripId}/start`, driverToken, 'POST', credentials())).status).toBe(400);
    expect((await request(`/admin/trips/${tripId}/start`, adminToken, 'PATCH')).status).toBe(409);
    const attempts = await Promise.all([tripId, secondTrip].map(id => request(`/driver/trips/${id}/start`, driverToken, 'POST', ready())));
    expect(attempts.map(item => item.status).sort()).toEqual([200, 409]);
    // Normalize the winning synthetic trip for later checks without changing server state outside the API.
    if (attempts[1].status === 200) {
      expect((await request(`/driver/trips/${secondTrip}/end`, driverToken, 'POST', credentials())).status).toBe(200);
      const start = await request(`/driver/trips/${tripId}/start`, driverToken, 'POST', ready());
      expect(start.status).toBe(200); sessionId = start.data.sessionId;
    } else sessionId = attempts[0].data.sessionId;
    expect((await request(`/admin/buses/${busId}/tracking-source`, adminToken, 'PATCH', { trackingSource: 'unconfigured' })).status).toBe(409);
    expect((await request(`/admin/drivers/${driverId}/unassign`, adminToken, 'PATCH')).status).toBe(409);
  });
  it('rejects unauthorized, cross-bus, cross-trip and replayed samples; exposes only location', async () => {
    expect((await request('/driver/telemetry/location', studentToken, 'POST', sample())).status).toBe(403);
    expect((await request('/driver/telemetry/location', driverToken, 'POST', { ...sample(), busId: 'different-bus' })).status).toBe(403);
    expect((await request('/driver/telemetry/location', driverToken, 'POST', { ...sample(), tripId: secondTrip })).status).toBe(403);
    expect((await request('/driver/telemetry/location', driverToken, 'POST', { ...sample(), installationId: 'other-installation' })).status).toBe(403);
    expect((await request('/telemetry/location', '', 'POST', { busId, source: 'esp32', latitude: 10, longitude: 78, timestamp: Date.now() }, { 'x-device-token': process.env.GPS_DEVICE_SECRET! })).status).toBe(403);
    const payload = sample();
    const transactionSpy = jest.spyOn(db, 'runTransaction');
    const collectionSpy = jest.spyOn(db, 'collection');
    const realtimeSpy = jest.spyOn(rtdb, 'ref');
    const before = mobileTelemetryStats();
    try {
      expect((await request('/driver/telemetry/location', driverToken, 'POST', payload)).status).toBe(200);
      expect(transactionSpy).not.toHaveBeenCalled();
      expect(collectionSpy).not.toHaveBeenCalled();
      expect(realtimeSpy).toHaveBeenCalledTimes(1);
      expect(mobileTelemetryStats().accepted - before.accepted).toBe(1);
    } finally { transactionSpy.mockRestore(); collectionSpy.mockRestore(); realtimeSpy.mockRestore(); }
    expect((await request('/driver/telemetry/location', driverToken, 'POST', payload)).status).toBe(409);
    const publicLocation = await request(`/buses/${busId}/location`, studentToken);
    expect(publicLocation.status).toBe(200);
    expect(publicLocation.data.source).toBe('phone_gps');
    expect(Object.keys(publicLocation.data)).not.toContain('installationHash');
    const duplicate = sample();
    if (duplicate.timestamp <= payload.timestamp) duplicate.timestamp = payload.timestamp + 1;
    const competing = await Promise.all([1, 2].map(() => request('/driver/telemetry/location', driverToken, 'POST', duplicate)));
    expect(competing.map(entry => entry.status).sort()).toEqual([200, 409]);
  });
  it('expires offline leases and revokes a racing sample on emergency stop', async () => {
    await mobileTrackingRef(driverId).child('session/expiresAt').set(Date.now() - 1);
    expect((await request('/driver/telemetry/location', driverToken, 'POST', sample())).status).toBe(403);
    const stateBeforeResume = await request('/driver/me', driverToken);
    const resumed = await request(`/driver/trips/${tripId}/resume`, driverToken, 'POST', { ...ready(), expectedVersion: stateBeforeResume.data.trackingVersion });
    expect(resumed.status).toBe(200); sessionId = resumed.data.sessionId;
    const [ingest, stopped] = await Promise.all([
      request('/driver/telemetry/location', driverToken, 'POST', sample()),
      request(`/driver/trips/${tripId}/emergency-stop`, driverToken, 'POST', credentials()),
    ]);
    expect([200, 403]).toContain(ingest.status); expect(stopped.status).toBe(200);
    expect((await getMobileState(driverId))?.location).toBeUndefined();
    expect((await db.collection('trips').doc(tripId).get()).get('status')).toBe('in_progress');
    expect((await request('/driver/telemetry/location', driverToken, 'POST', sample())).status).toBe(403);
    expect((await request(`/driver/trips/${tripId}/resume`, driverToken, 'POST', { ...ready(), expectedVersion: sessionId })).status).toBe(409);
  });
  it('recovers an abandoned fenced transition and prevents an older generation from reopening it', async () => {
    const state = await trackingRef(driverId).get();
    const generation = Number(state.get('generation')) + 1;
    await trackingRef(driverId).update({ generation, pendingTransition: { generation, startedAt: Date.now() - 31_000 } });
    await mobileTrackingRef(driverId).set({ generation, interruption: 'abandoned' });
    const own = await request('/driver/me', driverToken);
    const resumed = await request(`/driver/trips/${tripId}/resume`, driverToken, 'POST', { ...ready(), expectedVersion: own.data.trackingVersion });
    expect(resumed.status).toBe(200); sessionId = resumed.data.sessionId;
    expect((await getMobileState(driverId))?.generation).toBeGreaterThan(generation);
    const child = fork(resolve(__dirname, 'mobileColdBackend.ts'), [], { execArgv: ['--require', 'tsx/cjs'], silent: true });
    try {
      const port = await new Promise<number>((resolvePort, reject) => {
        const timer = setTimeout(() => reject(new Error('Cold backend did not start')), 20_000);
        child.once('error', () => { clearTimeout(timer); reject(new Error('Could not launch cold backend')); });
        child.once('exit', () => { clearTimeout(timer); reject(new Error('Cold backend exited before startup')); });
        child.once('message', value => { clearTimeout(timer); resolvePort(Number((value as { port: number }).port)); });
      });
      const cold = await fetch(`http://127.0.0.1:${port}/api/v1/driver/telemetry/location`, { method: 'POST',
        headers: { authorization: `Bearer ${driverToken}`, 'content-type': 'application/json' }, body: JSON.stringify(sample()) });
      expect(cold.status).toBe(200);
    } finally {
      if (child.connected) child.send('stop');
      await new Promise<void>(resolveExit => {
        if (child.exitCode !== null) return resolveExit();
        const timer = setTimeout(() => { child.kill(); resolveExit(); }, 5000);
        child.once('exit', () => { clearTimeout(timer); resolveExit(); });
      });
    }
    expect((await request(`/driver/trips/${tripId}/emergency-stop`, driverToken, 'POST', credentials())).status).toBe(200);
    expect((await getMobileState(driverId))?.location).toBeUndefined();
  });
  it('denies direct tracking access and direct driver and trip mutation', async () => {
    const base = `http://${TEST_FIREBASE_HOSTS.FIRESTORE_EMULATOR_HOST}/v1/projects/${TEST_FIREBASE_PROJECT}/databases/(default)/documents`;
    for (const [path, token] of [[`driverTracking/${driverId}`, driverToken], [`driverTracking/${driverId}`, adminToken], [`drivers/${driverId}`, studentToken], [`trips/${tripId}`, driverToken], [`liveLocations/${busId}`, driverToken]]) {
      const response = await fetch(`${base}/${path}`, { headers: { authorization: `Bearer ${token}` } });
      expect(response.status).toBe(403);
    }
    for (const token of [driverToken, adminToken, studentToken]) {
      const url = new URL(`http://${TEST_FIREBASE_HOSTS.FIREBASE_DATABASE_EMULATOR_HOST}/privateMobileTracking/${driverId}.json`);
      url.searchParams.set('ns', `${TEST_FIREBASE_PROJECT}-default-rtdb`);
      url.searchParams.set('auth', token);
      const read = await fetch(url);
      expect([401, 403]).toContain(read.status);
      const write = await fetch(url, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ generation: 999 }) });
      expect([401, 403]).toContain(write.status);
    }
    const response = await fetch(`${base}/trips/${tripId}`, { method: 'PATCH', headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ fields: { status: { stringValue: 'completed' } } }) });
    expect(response.status).toBe(403);
  });
  it('ends a driver trip transactionally and enforces explicit device revocation and re-pairing', async () => {
    const before = await request('/driver/me', driverToken);
    const resumed = await request(`/driver/trips/${tripId}/resume`, driverToken, 'POST', { ...ready(), expectedVersion: before.data.trackingVersion });
    expect(resumed.status).toBe(200); sessionId = resumed.data.sessionId;
    const [ingest, ended] = await Promise.all([
      request('/driver/telemetry/location', driverToken, 'POST', sample()),
      request(`/driver/trips/${tripId}/end`, driverToken, 'POST', credentials()),
    ]);
    expect([200, 403]).toContain(ingest.status); expect(ended.status).toBe(200);
    expect((await getMobileState(driverId))?.location).toBeUndefined();
    expect((await db.collection('trips').doc(tripId).get()).get('status')).toBe('completed');
    expect((await db.collection('buses').doc(busId).get()).get('currentTripId')).toBeUndefined();
    expect((await db.collection('drivers').doc(driverId).get()).get('currentTripId')).toBeUndefined();
    tripId = `third-${unique}`;
    await db.collection('trips').doc(tripId).set({ tripId, driverId, busId, routeId, status: 'scheduled' });
    const started = await request(`/driver/trips/${tripId}/start`, driverToken, 'POST', ready());
    expect(started.status).toBe(200); sessionId = started.data.sessionId;
    const [late, revoked] = await Promise.all([
      request('/driver/telemetry/location', driverToken, 'POST', sample()),
      request(`/admin/drivers/${driverId}/revoke`, adminToken, 'POST'),
    ]);
    expect([200, 403]).toContain(late.status); expect(revoked.status).toBe(200);
    expect((await trackingRef(driverId).get()).get('installationId')).toBeUndefined();
    expect((await getMobileState(driverId))?.location).toBeUndefined();
    expect((await request('/driver/telemetry/location', driverToken, 'POST', sample())).status).toBe(403);
    const pairing = await request(`/admin/drivers/${driverId}/pairing`, adminToken, 'POST');
    expect(pairing.status).toBe(201);
    const paired = await request('/driver/pair', driverToken, 'POST', { installationId, code: pairing.data.code });
    expect(paired.status).toBe(200); proof = paired.data.installationProof;
  });
  it('revokes pairing and prevents a concurrent resume or ingestion from surviving suspension', async () => {
    const stateBeforeResume = await request('/driver/me', driverToken);
    const resumed = await request(`/driver/trips/${tripId}/resume`, driverToken, 'POST', { ...ready(), expectedVersion: stateBeforeResume.data.trackingVersion });
    expect(resumed.status).toBe(200); sessionId = resumed.data.sessionId;
    const [ingest, suspension] = await Promise.all([
      request('/driver/telemetry/location', driverToken, 'POST', sample()),
      request(`/admin/drivers/${driverId}/suspend`, adminToken, 'POST'),
    ]);
    expect([200, 401, 403]).toContain(ingest.status); expect(suspension.status).toBe(200);
    const state = await trackingRef(driverId).get();
    expect((await getMobileState(driverId))?.session).toBeUndefined(); expect((await getMobileState(driverId))?.location).toBeUndefined(); expect(state.get('installationId')).toBeUndefined();
    expect([401, 403]).toContain((await request(`/driver/trips/${tripId}/resume`, driverToken, 'POST', ready())).status);
    expect((await request(`/admin/trips/${tripId}/cancel`, adminToken, 'PATCH', {})).status).toBe(200);
  });
  it('retains registered ESP32 authorization when switching after a completed mobile trip', async () => {
    const deviceId = `esp32-${unique}`;
    const registry = await request('/admin/gps-devices', adminToken, 'POST', { deviceId, displayName: 'Synthetic ESP32', deviceType: 'esp32', assignedBusId: busId, firmwareVersion: 'test', reportingIntervalSeconds: 5, enabled: true });
    expect(registry.status).toBe(201);
    expect((await request(`/admin/buses/${busId}/tracking-source`, adminToken, 'PATCH', { trackingSource: 'esp32' })).status).toBe(200);
    const input = { busId, source: 'esp32', latitude: 10, longitude: 78, timestamp: Date.now() };
    const headers = { 'x-device-id': deviceId, 'x-device-token': registry.data.provisioningToken };
    expect((await request('/telemetry/location', '', 'POST', input, headers)).status).toBe(200);
    expect((await request('/telemetry/location', '', 'POST', { ...input, timestamp: Date.now() }, { ...headers, 'x-device-token': process.env.GPS_DEVICE_SECRET! })).status).toBe(401);
    expect((await request('/telemetry/location', '', 'POST', { ...input, source: 'phone_gps', timestamp: Date.now() }, headers)).status).toBe(403);
    expect((await request(`/admin/buses/${busId}/tracking-source`, adminToken, 'PATCH', { trackingSource: 'unconfigured' })).status).toBe(200);
    expect((await request('/telemetry/location', '', 'POST', { ...input, timestamp: Date.now() }, headers)).status).toBe(403);
  });
  it('blocks active ESP32 reassignment while permitting device disable', async () => {
    const id = `guard-bus-${unique}`;
    const deviceId = `guard-device-${unique}`;
    await db.collection('buses').doc(id).set({ busId: id, status: 'active' });
    const registry = await request('/admin/gps-devices', adminToken, 'POST', { deviceId, displayName: 'Synthetic ESP32 guard', deviceType: 'esp32', assignedBusId: id, firmwareVersion: 'test', reportingIntervalSeconds: 5, enabled: true });
    expect(registry.status).toBe(201);
    expect((await request(`/admin/buses/${id}/tracking-source`, adminToken, 'PATCH', { trackingSource: 'esp32' })).status).toBe(200);
    await db.collection('buses').doc(id).update({ currentTripId: `guard-trip-${unique}` });
    expect((await request(`/admin/gps-devices/${deviceId}`, adminToken, 'PATCH', { assignedBusId: null })).status).toBe(409);
    expect((await request(`/admin/gps-devices/${deviceId}`, adminToken, 'PATCH', { deviceType: 'simulator' })).status).toBe(409);
    expect((await request(`/admin/buses/${id}`, adminToken, 'PATCH', { gpsDeviceId: 'other-device' })).status).toBe(409);
    expect((await request(`/admin/gps-devices/${deviceId}`, adminToken, 'PATCH', { enabled: false })).status).toBe(200);
  });

  it('fences a delayed earlier activation when a newer revocation supersedes it', async () => {
    const id = `fence-${unique}`;
    let reached!: () => void; const reachedCommit = new Promise<void>(resolve => { reached = resolve; });
    let release!: () => void; const blocked = new Promise<void>(resolve => { release = resolve; });
    const earlier = withTrackingTransition(id, 'start', async () => {}, async (tx, state) => {
      reached(); await blocked;
      tx.set(state.ref, { trackingVersion: 'synthetic' }, { merge: true });
      return { result: true, activation: { installationId: 'synthetic', installationHash: '0'.repeat(64), session: {
        id: randomUUID(), uid: id, busId, tripId, startedAt: Date.now(), expiresAt: Date.now() + 60_000,
      } } };
    }).then(() => 'accepted', () => 'rejected');
    await reachedCommit;
    // The old Firestore transaction holds a lock while in its callback, so release it after
    // requesting the superseding operation. The resulting order is still closed at revocation.
    const later = withTrackingTransition(id, 'revoked', async () => {}, async () => ({ result: true }), true);
    release(); await earlier; await later;
    expect((await getMobileState(id))?.session).toBeUndefined();
    expect((await getMobileState(id))?.interruption).toBe('revoked');
  });

});
