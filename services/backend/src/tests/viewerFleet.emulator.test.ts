import { fork, type ChildProcess, execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { io, type Socket } from 'socket.io-client';
import { closeFirebaseApp, auth, db } from '../config/firebase';
import { assertTestFirebaseEnvironment, TEST_FIREBASE_HOSTS } from '../config/testFirebase';
import { mobileTrackingRef } from '../services/driverTracking';
import type { FleetFrame } from '../services/trackingSockets';

jest.setTimeout(240_000);
const integration = process.env.CAPTAIN_CAMPUS_INTEGRATION === '1' ? describe : describe.skip;
const viewerCounts = process.env.CAPTAIN_CAMPUS_QUOTA_SMOKE === '1' ? [50] : [50, 100, 250, 500];
const percentile = (values: number[], fraction: number) => Math.round([...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * fraction) - 1)] ?? 0);
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function parallel<T>(items: T[], work: (item: T, index: number) => Promise<void>, limit = 20) {
  for (let offset = 0; offset < items.length; offset += limit) await Promise.all(items.slice(offset, offset + limit).map((item, i) => work(item, offset + i)));
}
interface Metrics { rss: number; peak: number; cpu: NodeJS.CpuUsage; sockets: { handshakes: number; authChecks: number; profileReads: number; publications: number; outboundBytes: number; connected: number; profileListeners: number }; transit: { cached: number; fallback: number }; rtdbSent: number; rtdbReceived: number; pid: number }

integration('bounded shared-WiFi live location viewers', () => {
  const suffix = randomUUID();
  const viewers: Array<{ uid: string; token: string }> = [];
  const fleet = Array.from({length: 50}, (_, i) => ({ driverId: `viewer-driver-${i}-${suffix}`, busId: `viewer-bus-${i}-${suffix}`, tripId: `viewer-trip-${i}-${suffix}`, sessionId: randomUUID() }));
  const results: object[] = [];
  let child: ChildProcess;
  let origin: string;
  let clients: Socket[] = [];
  async function updateFleet(latitude: number) {
    const now = Date.now();
    await parallel(fleet, async item => {
      await mobileTrackingRef(item.driverId).set({ generation: 1, session: { id: item.sessionId, uid: item.driverId, busId: item.busId, tripId: item.tripId, startedAt: now - 1000, expiresAt: now + 60_000 },
        location: { busId: item.busId, tripId: item.tripId, latitude, longitude: 78, timestamp: now, serverTimestamp: now, source: 'phone_gps', accuracy: 10 } });
    });
  }
  const signIn = async (email: string) => {
    const result = await fetch(`http://${TEST_FIREBASE_HOSTS.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'synthetic-viewer-test-password', returnSecureToken: true }) });
    if (!result.ok) throw new Error(`Synthetic sign-in failed (${result.status})`);
    return ((await result.json()) as { idToken: string }).idToken;
  };
  async function metrics(): Promise<Metrics> {
    return new Promise((resolveMetrics, reject) => {
      const timeout = setTimeout(() => { child.off('message', onMessage); reject(new Error('Backend metrics timed out')); }, 10_000);
      const onMessage = (message: unknown) => { if ((message as { metrics?: boolean }).metrics) { clearTimeout(timeout); child.off('message', onMessage); resolveMetrics(message as Metrics); } };
      child.on('message', onMessage); child.send('metrics');
    });
  }
  beforeAll(async () => {
    assertTestFirebaseEnvironment();
    const batch = db.batch();
    for (const item of fleet) {
      batch.set(db.collection('buses').doc(item.busId), { busId: item.busId, status: 'active', trackingSource: 'mobile_gps', driverId: item.driverId, currentTripId: item.tripId });
      batch.set(db.collection('trips').doc(item.tripId), { tripId: item.tripId, busId: item.busId, routeId: 'viewer-synthetic-route', status: 'in_progress' });
    }
    await batch.commit(); await updateFleet(10);
    await parallel(Array.from({ length: Math.max(...viewerCounts) }, (_, i) => i), async i => {
      const email = `load-viewer-${i}-${suffix}@example.test`;
      const account = await auth.createUser({ email, password: 'synthetic-viewer-test-password' });
      viewers[i] = { uid: account.uid, token: await signIn(email) };
    }, 16);
    for (let offset = 0; offset < viewers.length; offset += 250) {
      const profiles = db.batch(); for (const viewer of viewers.slice(offset, offset + 250)) profiles.set(db.collection('users').doc(viewer.uid), { role: 'student', status: 'active' });
      await profiles.commit();
    }
    child = fork(resolve(__dirname, 'viewerLoadBackend.ts'), [], { execArgv: ['--require', 'tsx/cjs'], silent: true });
    const port = await new Promise<number>((resolvePort, reject) => {
      const timer = setTimeout(() => reject(new Error('Independent backend startup timed out')), 30_000);
      child.once('exit', () => { clearTimeout(timer); reject(new Error('Backend exited before readiness')); });
      child.once('message', message => { clearTimeout(timer); resolvePort((message as { port: number }).port); });
    });
    origin = `http://127.0.0.1:${port}`;
    await updateFleet(10);
    const probe = await fetch(`${origin}/api/v1/transit/locations`, { headers: { authorization: `Bearer ${viewers[0].token}` } });
    expect(probe.status).toBe(200); await probe.json();
    await delay(500);
  });
  afterAll(async () => {
    for (const socket of clients) socket.disconnect();
    if (child?.connected) child.send('stop');
    if (child && child.exitCode === null) await new Promise<void>(resolveExit => { const timer = setTimeout(() => { child.kill(); resolveExit(); }, 6000); child.once('exit', () => { clearTimeout(timer); resolveExit(); }); });
    await closeFirebaseApp();
  });
  for (const count of viewerCounts) it(`serves ${count} simultaneous student viewers`, async () => {
    clients = [];
    await updateFleet(10);
    const before = await metrics(); child.send('resetPeak');
    const start = performance.now(), harnessCpu = process.cpuUsage();
    let harnessPeak = process.memoryUsage().rss;
    const monitor = setInterval(() => { harnessPeak = Math.max(harnessPeak, process.memoryUsage().rss); }, 100);
    const rest: number[] = [], first: number[] = [], push: number[] = [];
    try {
      await parallel(viewers.slice(0, count), async viewer => {
        const began = performance.now();
        const response = await fetch(`${origin}/api/v1/transit/locations`, { headers: { authorization: `Bearer ${viewer.token}` }, signal: AbortSignal.timeout(20_000) });
        expect(response.status).toBe(200); await response.json(); rest.push(performance.now() - began);
        const socket = io(origin, { auth: { token: viewer.token }, transports: ['websocket'], forceNew: true, reconnection: false });
        clients.push(socket);
        await new Promise<void>((resolveFirst, reject) => {
          const timer = setTimeout(() => reject(new Error('Initial fleet frame timeout')), 20_000);
          socket.once('connect_error', () => { clearTimeout(timer); reject(new Error('Viewer handshake denied')); });
          socket.once('connect', () => socket.emit('subscribe:fleet'));
          socket.once('fleet:locations', (frame: FleetFrame) => { clearTimeout(timer); if (!frame.full || Object.keys(frame.locations).length !== 50) return reject(new Error('Incomplete initial projection')); first.push(performance.now() - began); resolveFirst(); });
        });
      }, 20);
      const joined = await metrics();
      expect(joined.sockets.connected).toBe(count); expect(joined.sockets.profileListeners).toBe(count);
      const deliver = async (latitude: number) => {
        const deliveries = clients.map(socket => new Promise<void>((resolveFrame, reject) => {
          const timer = setTimeout(() => { socket.off('fleet:locations', receive); reject(new Error('Viewer update timed out')); }, 20_000);
          const receive = (frame: FleetFrame) => { const location = frame.locations[fleet[0].busId]; if (location?.latitude !== latitude) return;
            clearTimeout(timer); socket.off('fleet:locations', receive); push.push(Date.now() - frame.serverAt); resolveFrame(); };
          socket.on('fleet:locations', receive);
        }));
        await updateFleet(latitude); await Promise.all(deliveries);
      };
      await deliver(10.01); await deliver(10.02);
      const after = await metrics();
      const cpu = process.cpuUsage(harnessCpu);
      const rtdbConnections = process.platform === 'win32' ? execFileSync('netstat.exe', ['-ano', '-p', 'TCP'], { encoding: 'utf8' }).split(/\r?\n/)
        .filter(line => new RegExp(`127\\.0\\.0\\.1:9000\\s+ESTABLISHED\\s+${after.pid}\\s*$`).test(line)).length : null;
      const measured = { viewers: count, buses: 50, restRequests: rest.length, deliveredUpdates: push.length,
        restP95Ms: percentile(rest, .95), initialP95Ms: percentile(first, .95), pushP95Ms: percentile(push, .95),
        profileInitialReads: joined.sockets.profileReads - before.sockets.profileReads, profileReadsDuringPush: after.sockets.profileReads - joined.sockets.profileReads,
        authChecks: after.sockets.authChecks - before.sockets.authChecks, cachedReads: after.transit.cached - before.transit.cached,
        fallbackReads: after.transit.fallback - before.transit.fallback, rtdbReceivedBytes: after.rtdbReceived - before.rtdbReceived,
        rtdbSentBytes: after.rtdbSent - before.rtdbSent, outboundBytes: after.sockets.outboundBytes - before.sockets.outboundBytes,
        pushOutboundBytes: after.sockets.outboundBytes - joined.sockets.outboundBytes, rtdbConnections, socketConnections: after.sockets.connected,
        backendCpuMs: Math.round((after.cpu.user + after.cpu.system - before.cpu.user - before.cpu.system) / 1000),
        backendPeakMiB: Math.round(after.peak / 1048576), harnessCpuMs: Math.round((cpu.user + cpu.system) / 1000), harnessPeakMiB: Math.round(harnessPeak / 1048576), elapsedMs: Math.round(performance.now() - start) };
      results.push(measured); process.stdout.write(`VIEWERS ${JSON.stringify(measured)}\n`);
      writeFileSync(process.env.CAPTAIN_CAMPUS_VIEWER_METRICS_PATH ?? 'test-results/h732b/viewer-metrics.json', JSON.stringify(results, null, 2));
      expect(measured.profileReadsDuringPush).toBe(0); expect(measured.fallbackReads).toBe(0); expect(push.length).toBe(count * 2);
    } finally { clearInterval(monitor); for (const socket of clients) socket.disconnect(); clients = []; }
    for (let i = 0; i < 30; i++) { if ((await metrics()).sockets.connected === 0) break; await delay(100); }
    expect((await metrics()).sockets.connected).toBe(0);
  });
  it('rejects unauthenticated sockets and disconnects a suspended viewer', async () => {
    const rejected = io(origin, { transports: ['websocket'], forceNew: true, reconnection: false });
    try { await new Promise<void>((resolveError, reject) => { const timer = setTimeout(() => reject(new Error('Missing denial')), 10000); rejected.once('connect_error', () => { clearTimeout(timer); resolveError(); }); }); } finally { rejected.disconnect(); }
    const viewer = viewers[0];
    const socket = io(origin, { auth: { token: viewer.token }, transports: ['websocket'], forceNew: true, reconnection: false });
    try {
      await new Promise<void>((resolveConnect, reject) => { const timer = setTimeout(() => reject(new Error('Connect timeout')), 10000); socket.once('connect', () => { clearTimeout(timer); resolveConnect(); }); });
      const disconnected = new Promise<void>((resolveDisconnect, reject) => { const timer = setTimeout(() => reject(new Error('Suspension did not disconnect')), 10000); socket.once('disconnect', () => { clearTimeout(timer); resolveDisconnect(); }); });
      await db.collection('users').doc(viewer.uid).update({ status: 'suspended' }); await disconnected;
      expect(socket.connected).toBe(false);
    } finally { socket.disconnect(); }
  });
});
