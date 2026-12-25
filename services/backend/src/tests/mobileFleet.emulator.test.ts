import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Server as SocketServer } from 'socket.io';
import { closeFirebaseApp, db, rtdb } from '../config/firebase';
import { assertTestFirebaseEnvironment, TEST_FIREBASE_HOSTS } from '../config/testFirebase';
import api from '../routes';
import { errorHandler } from '../middleware/errorHandler';
import { deviceTokenHash } from '../utils/deviceCredentials';
import { mobileTrackingRef, mobileTelemetryStats, trackingRef, withTrackingTransition } from '../services/driverTracking';
import { getTransitLocations, startTransitLocationFeed } from '../utils/transitLocations';
import { attachTrackingSockets } from '../services/trackingSockets';

jest.setTimeout(240_000);
const integration = process.env.CAPTAIN_CAMPUS_INTEGRATION === '1' ? describe : describe.skip;
const fleetSizes = process.env.CAPTAIN_CAMPUS_QUOTA_SMOKE === '1' ? [5] : [5, 10, 20, 50];
// Test-only SDK transport counters. No credentials or payload contents are read or printed.
function transportBytes() {
  const raw = (rtdb as unknown as { _delegate: { _repo: { stats_: { get(): Record<string, number> } } } })._delegate._repo.stats_.get();
  return { sent: raw.bytes_sent ?? 0, received: raw.bytes_received ?? 0 };
}
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const percentile = (values: number[], fraction: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? 0);
};
async function parallel<T>(items: T[], work: (item: T) => Promise<void>, limit = 16) {
  for (let offset = 0; offset < items.length; offset += limit) await Promise.all(items.slice(offset, offset + limit).map(work));
}
async function syntheticAccount(email: string) {
  const response = await fetch(`http://${TEST_FIREBASE_HOSTS.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'synthetic-load-password', returnSecureToken: true }),
  });
  if (!response.ok) throw new Error(`Synthetic sign-up failed (${response.status})`);
  return await response.json() as { localId: string; idToken: string };
}

integration('bounded mobile fleet and authenticated viewer traffic', () => {
  const suffix = randomUUID();
  const fleet: Array<{ uid: string; token: string; busId: string; tripId: string; proof: string; installationId: string; sessionId: string }> = [];
  const viewers: string[] = [];
  const transactions: Record<string, unknown>[] = [];
  let server: http.Server;
  let io: SocketServer;
  let origin: string;
  let stopFeed: () => void;
  let stopSocket: () => void;
  beforeAll(async () => {
    assertTestFirebaseEnvironment();
    const app = express(); app.use(express.json()); app.use('/api/v1', api); app.use(errorHandler);
    server = http.createServer(app); io = new SocketServer(server);
    stopFeed = startTransitLocationFeed(); stopSocket = attachTrackingSockets(io);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await parallel([...Array(Math.max(...fleetSizes)).keys()], async i => {
      const account = await syntheticAccount(`load-driver-${i}-${suffix}@example.test`);
      fleet[i] = { uid: account.localId, token: account.idToken, busId: `load-bus-${i}-${suffix}`, tripId: `load-trip-${i}-${suffix}`,
        proof: randomUUID(), installationId: `load-install-${i}-${suffix}`, sessionId: randomUUID() };
    }, 8);
    await parallel([...Array(10).keys()], async i => {
      const account = await syntheticAccount(`load-viewer-${i}-${suffix}@example.test`);
      viewers[i] = account.idToken;
      await db.collection('users').doc(account.localId).set({ role: 'student', status: 'active' });
    }, 8);
  });
  afterAll(async () => {
    stopFeed?.(); stopSocket?.();
    if (io) await new Promise<void>(resolve => io.close(() => resolve()));
    await closeFirebaseApp();
  });
  async function send(path: string, token: string, body?: object) {
    const start = performance.now();
    const response = await fetch(`${origin}/api/v1${path}`, { method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20_000) });
    const payload = await response.json() as { data?: unknown };
    return { status: response.status, elapsed: performance.now() - start, data: payload.data };
  }
  async function prepare(count: number) {
    const batch = db.batch();
    for (const item of fleet.slice(0, count)) {
      batch.set(db.collection('users').doc(item.uid), { role: 'driver', status: 'active' });
      batch.set(db.collection('drivers').doc(item.uid), { driverId: item.uid, authUid: item.uid, status: 'active', currentBusId: item.busId, currentTripId: item.tripId });
      batch.set(db.collection('buses').doc(item.busId), { busId: item.busId, status: 'active', trackingSource: 'mobile_gps', driverId: item.uid, currentTripId: item.tripId });
      batch.set(db.collection('trips').doc(item.tripId), { tripId: item.tripId, busId: item.busId, driverId: item.uid, routeId: 'synthetic-route', status: 'in_progress' });
    }
    await batch.commit();
    await parallel(fleet.slice(0, count), async item => {
      const now = Date.now();
      await mobileTrackingRef(item.uid).set({ generation: 1, installationId: item.installationId, installationHash: deviceTokenHash(item.proof),
        session: { id: item.sessionId, uid: item.uid, busId: item.busId, tripId: item.tripId, startedAt: now, expiresAt: now + 60_000 } });
    });
    // Wait only until shared listeners are initialized, verified by a probe requiring no new Firestore query.
    for (let attempt = 0; attempt < 30; attempt++) {
      const probe = jest.spyOn(db, 'collection');
      await getTransitLocations();
      const ready = probe.mock.calls.length === 0; probe.mockRestore();
      if (ready) return;
      await delay(200);
    }
    throw new Error('Shared location subscriptions did not initialize.');
  }
  for (const count of fleetSizes) it(`measures ${count} buses with five viewers per bus`, async () => {
    await prepare(count);
    const active = fleet.slice(0, count);
    const telemetryTimes: number[] = [], viewerTimes: number[] = [];
    const before = mobileTelemetryStats();
    const transportBefore = transportBytes();
    const fsCollections = jest.spyOn(db, 'collection');
    const fsTransactions = jest.spyOn(db, 'runTransaction');
    const memoryBefore = process.memoryUsage().rss;
    let rssPeak = memoryBefore;
    const monitor = setInterval(() => { rssPeak = Math.max(rssPeak, process.memoryUsage().rss); }, 100);
    const cpuStart = process.cpuUsage(), started = performance.now();
    const submit = async (round: number) => parallel(active, async item => {
      const response = await send('/driver/telemetry/location', item.token, { installationId: item.installationId, installationProof: item.proof,
        sessionId: item.sessionId, busId: item.busId, tripId: item.tripId, source: 'phone_gps', latitude: 10 + round * 0.001,
        longitude: 78, accuracy: 10, speed: 25, timestamp: Date.now() });
      expect(response.status).toBe(200); telemetryTimes.push(response.elapsed);
    });
    const poll = async (requireLocation = false) => parallel(active.flatMap(item => Array.from({ length: 5 }, (_, i) => ({ item, token: viewers[(i + active.indexOf(item)) % viewers.length] }))), async ({ item, token }) => {
      const response = await send(`/buses/${item.busId}/location`, token);
      expect(response.status).toBe(200); viewerTimes.push(response.elapsed);
      // A viewer may arrive before the first sample, so unavailable is valid; never expose session fields.
      if (requireLocation) expect(response.data).toBeTruthy();
      if (response.data) expect(Object.keys(response.data as object)).not.toContain('installationHash');
    });
    try {
      await Promise.all([submit(1), poll()]);
      await delay(Math.max(0, 5000 - (performance.now() - started)));
      await submit(2);
      await delay(Math.max(0, 10_000 - (performance.now() - started)));
      await poll(true);
      const after = mobileTelemetryStats();
      const transportAfter = transportBytes();
      const cpu = process.cpuUsage(cpuStart);
      const rtdbTcpConnections = process.platform === 'win32' ? execFileSync('netstat.exe', ['-ano', '-p', 'TCP'], { encoding: 'utf8' }).split(/\r?\n/)
        .filter(line => new RegExp(`127\\.0\\.0\\.1:9000\\s+ESTABLISHED\\s+${process.pid}\\s*$`).test(line)).length : null;
      const measured = { buses: count, telemetry: telemetryTimes.length, viewerRequests: viewerTimes.length,
        telemetryP50Ms: percentile(telemetryTimes, .5), telemetryP95Ms: percentile(telemetryTimes, .95),
        viewerP50Ms: percentile(viewerTimes, .5), viewerP95Ms: percentile(viewerTimes, .95),
        transactions: after.accepted - before.accepted, callbacks: after.callbacks - before.callbacks, proposedBytes: after.proposedBytes - before.proposedBytes,
        rtdbSentBytes: transportAfter.sent - transportBefore.sent, rtdbReceivedBytes: transportAfter.received - transportBefore.received,
        firestoreUserReads: fsCollections.mock.calls.filter(call => call[0] === 'users').length,
        otherFirestoreCollections: fsCollections.mock.calls.filter(call => call[0] !== 'users').length,
        firestoreTransactions: fsTransactions.mock.calls.length, elapsedMs: Math.round(performance.now() - started),
        cpuMs: Math.round((cpu.user + cpu.system) / 1000), rtdbTcpConnections,
        rssPeakMiB: Math.round(rssPeak / 1024 / 1024), logicalConcurrencyPerStream: 16 };
      transactions.push(measured);
      process.stdout.write(`LOAD ${JSON.stringify(measured)}\n`);
      writeFileSync(process.env.CAPTAIN_CAMPUS_MOBILE_METRICS_PATH ?? 'test-results/h732a/bandwidth-metrics.json', JSON.stringify(transactions, null, 2));
      expect(measured.rtdbReceivedBytes).toBeGreaterThan(0);
      expect(measured.firestoreTransactions).toBe(0);
      expect(measured.otherFirestoreCollections).toBe(0);
      expect(measured.firestoreUserReads).toBe(viewerTimes.length);
    } finally { clearInterval(monitor); fsCollections.mockRestore(); fsTransactions.mockRestore(); }
  });
  it('authenticates Socket.IO and delivers the same redacted location to subscribed viewers', async () => {
    await prepare(5);
    const item = fleet[0];
    const result = await send('/driver/telemetry/location', item.token, { installationId: item.installationId, installationProof: item.proof,
      sessionId: item.sessionId, busId: item.busId, tripId: item.tripId, source: 'phone_gps', latitude: 10, longitude: 78, accuracy: 10, timestamp: Date.now() });
    expect(result.status).toBe(200);
    const observe = (token?: string) => new Promise<{ accepted: boolean; location?: unknown }>((resolve, reject) => {
      const socket = new WebSocket(origin.replace('http:', 'ws:') + '/socket.io/?EIO=4&transport=websocket');
      const timeout = setTimeout(() => { socket.close(); reject(new Error('Socket verification timed out')); }, 15_000);
      const done = (value: { accepted: boolean; location?: unknown }) => { clearTimeout(timeout); socket.close(); resolve(value); };
      socket.addEventListener('message', event => {
        const packet = String(event.data);
        if (packet.startsWith('0')) socket.send(`40${JSON.stringify(token ? { token } : {})}`);
        else if (packet === '2') socket.send('3');
        else if (packet.startsWith('44')) done({ accepted: false });
        else if (packet.startsWith('40')) socket.send(`42${JSON.stringify(['subscribe:bus', item.busId])}`);
        else if (packet.startsWith('42')) {
          const [name, data] = JSON.parse(packet.slice(2));
          if (name === 'bus:location' && data.busId === item.busId && data.location) done({ accepted: true, location: data.location });
        }
      });
    });
    expect((await observe()).accepted).toBe(false);
    expect((await observe(item.token)).accepted).toBe(false);
    const delivered = await observe(viewers[0]);
    expect(delivered.accepted).toBe(true);
    expect(Object.keys(delivered.location as object)).not.toContain('installationHash');
  });
  it('removes a locally cached location immediately after the authoritative fence closes', async () => {
    await prepare(5);
    const item = fleet[0];
    const response = await send('/driver/telemetry/location', item.token, { installationId: item.installationId, installationProof: item.proof,
      sessionId: item.sessionId, busId: item.busId, tripId: item.tripId, source: 'phone_gps', latitude: 10, longitude: 78, accuracy: 10, timestamp: Date.now() });
    expect(response.status).toBe(200);
    for (let attempt = 0; attempt < 30 && !(await getTransitLocations(item.busId))[item.busId]; attempt++) await delay(100);
    expect(Boolean((await getTransitLocations(item.busId))[item.busId])).toBe(true);
    await trackingRef(item.uid).set({ generation: 1 }, { merge: true });
    await withTrackingTransition(item.uid, 'revoked', async () => {}, async () => ({ result: true }), true);
    expect((await getTransitLocations(item.busId))[item.busId]).toBeUndefined();
  });

});
