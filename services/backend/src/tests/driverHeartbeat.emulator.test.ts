import express from 'express';
import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { closeFirebaseApp, auth, db, rtdb } from '../config/firebase';
import { assertTestFirebaseEnvironment } from '../config/testFirebase';
import { driverRouter } from '../routes/driverApp';
import { errorHandler } from '../middleware/errorHandler';
import { getMobileState, mobileTrackingRef, withTrackingTransition } from '../services/driverTracking';
import { deviceTokenHash, mintDeviceToken } from '../utils/deviceCredentials';

const integration = process.env.CAPTAIN_CAMPUS_INTEGRATION === '1' ? describe : describe.skip;
jest.setTimeout(60_000);
integration('Driver location-independent lease renewal', () => {
  const uid = `heartbeat-${randomUUID()}`, busId = `bus-${uid}`, tripId = `trip-${uid}`;
  const installationId = randomUUID(), installationProof = mintDeviceToken(), sessionId = randomUUID();
  let server: Server, origin: string, bearer: string;
  const body = (timestamp = Date.now()) => ({ installationId, installationProof, sessionId, busId, tripId,
    gpsReady: true, locationPermission: true, consent: true, timestamp });
  async function post(path: string, payload: object) {
    const response = await fetch(`${origin}/driver/telemetry/${path}`, { method: 'POST', headers: {
      authorization: `Bearer ${bearer}`, 'content-type': 'application/json',
    }, body: JSON.stringify(payload) });
    return { status: response.status, data: (await response.json() as { data?: unknown }).data };
  }
  beforeAll(async () => {
    assertTestFirebaseEnvironment();
    const email = `${uid}@example.test`, password = 'synthetic-local-password';
    await auth.createUser({ uid, email, password });
    const login = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    expect(login.ok).toBe(true); bearer = (await login.json() as { idToken: string }).idToken;
    await mobileTrackingRef(uid).set({ generation: 1, installationId, installationHash: deviceTokenHash(installationProof),
      session: { id: sessionId, uid, busId, tripId, startedAt: Date.now() - 120_000, expiresAt: Date.now() + 1000 * 45 } });
    await db.collection('driverTracking').doc(uid).set({ generation: 1 });
    const app = express(); app.use(express.json()); app.use('/driver', driverRouter); app.use(errorHandler);
    server = await new Promise<Server>(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => { if (server) await new Promise<void>(resolve => server.close(() => resolve())); await closeFirebaseApp(); });

  it('renews after a delayed first fix, with zero Firestore calls and no location', async () => {
    const first = body();
    const collections = jest.spyOn(db, 'collection'); const transactions = jest.spyOn(db, 'runTransaction');
    const realtime = jest.spyOn(rtdb, 'ref');
    try {
      expect(await post('heartbeat', first)).toMatchObject({ status: 200, data: { renewed: true } });
      expect(collections).not.toHaveBeenCalled(); expect(transactions).not.toHaveBeenCalled(); expect(realtime).toHaveBeenCalledTimes(1);
    } finally { collections.mockRestore(); transactions.mockRestore(); realtime.mockRestore(); }
    const state = await getMobileState(uid);
    expect(state?.location).toBeUndefined(); expect(state?.session?.expiresAt).toBeGreaterThan(Date.now() + 50_000);
    expect((await post('heartbeat', first)).status).toBe(409);
    expect((await post('heartbeat', { ...body(), busId: 'wrong-bus' })).status).toBe(403);
    expect((await post('heartbeat', { ...body(), tripId: 'wrong-trip' })).status).toBe(403);
    expect((await post('heartbeat', { ...body(), sessionId: randomUUID() })).status).toBe(403);
    expect((await post('heartbeat', { ...body(), installationProof: mintDeviceToken() })).status).toBe(403);
    expect((await post('heartbeat', { ...body(), locationPermission: false })).status).toBe(400);
    expect((await post('heartbeat', { ...body(), latitude: 10 })).status).toBe(400);
  });
  it('accepts a later accurate sample without letting heartbeats refresh its timestamp', async () => {
    const sample = { installationId, installationProof, sessionId, busId, tripId, source: 'phone_gps',
      latitude: 10, longitude: 78, accuracy: 8, timestamp: Date.now() };
    expect((await post('location', sample)).status).toBe(200);
    const previous = (await getMobileState(uid))?.location;
    expect((await post('heartbeat', body())).status).toBe(200);
    expect((await getMobileState(uid))?.location).toEqual(previous);
    expect((await post('location', sample)).status).toBe(409);
  });
  it('rejects expired leases and concurrent revocation cannot reopen the gate', async () => {
    await mobileTrackingRef(uid).child('session/expiresAt').set(Date.now() - 1);
    expect((await post('heartbeat', body())).status).toBe(403);
    await mobileTrackingRef(uid).child('session/expiresAt').set(Date.now() + 60_000);
    const [renew] = await Promise.all([post('heartbeat', body()),
      withTrackingTransition(uid, 'revoked', async () => {}, async () => ({ result: true }), true)]);
    expect([200, 403]).toContain(renew.status);
    expect((await getMobileState(uid))?.session).toBeUndefined();
    expect((await post('heartbeat', body())).status).toBe(403);
  });
});
