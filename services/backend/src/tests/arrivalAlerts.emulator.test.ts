import express from 'express';
import { AddressInfo } from 'node:net';
import { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { LiveLocation, Route, Stop } from '@captain-campus/shared_types';
import { closeFirebaseApp, firebaseApp, auth, db, messaging, rtdb } from '../config/firebase';
import { assertTestFirebaseEnvironment, TEST_FIREBASE_PROJECT } from '../config/testFirebase';
import api from '../routes';
import { errorHandler } from '../middleware/errorHandler';
import { ArrivalAlertProcessor, ArrivalCandidate, arrivalMetrics, arrivalNotificationId, arrivalWindowId, startArrivalAlerts } from '../services/arrivalAlerts';
import { arrivalGeometry } from '../services/arrivalProgress';
import { cachedArrivalSnapshot, startTransitLocationFeed } from '../utils/transitLocations';
import { mobileTrackingRef } from '../services/driverTracking';
import { deviceTokenHash, gpsCredentialCollection, mintDeviceToken } from '../utils/deviceCredentials';
import { registerNotificationDevice } from '../services/notificationDevices';

jest.setTimeout(90_000);
const integration = process.env.CAPTAIN_CAMPUS_INTEGRATION === '1' ? describe : describe.skip;
integration('Approaching-bus alerts with isolated accepted telemetry and stub FCM', () => {
  const prefix = `arrival-${randomUUID()}`;
  const routeId = `${prefix}-route`, pickup = `${prefix}-pickup`, campus = `${prefix}-campus`, originStop = `${prefix}-origin`;
  const espBus = `${prefix}-esp`, mobileBus = `${prefix}-mobile`, espTrip = `${prefix}-esp-trip`, mobileTrip = `${prefix}-mobile-trip`;
  const deviceId = `${prefix}-device`, driverId = `${prefix}-driver`, sessionId = randomUUID(), installId = randomUUID();
  const hardwareProof = mintDeviceToken(), mobileProof = mintDeviceToken(), password = randomUUID();
  const recipient = `${prefix}-recipient`, retryStudent = `${prefix}-retry`, optOut = `${prefix}-optout`, wrongRoute = `${prefix}-wrong-route`, wrongStop = `${prefix}-wrong-stop`, suspended = `${prefix}-suspended`;
  const revokedConsent = `${prefix}-revoked-consent`;
  const firstToken = mintDeviceToken(), retryToken = mintDeviceToken();
  let studentToken: string, otherToken: string, driverToken: string;
  let server: Server, base: string, stopFeed: () => void, worker: ReturnType<typeof startArrivalAlerts>;
  const stopList = [[originStop, 10], [pickup, 10.035], [campus, 10.05]].map(([stopId, latitude]) => ({ stopId, name: stopId, latitude, longitude: 78, status: 'active' } as Stop));
  const route = { routeId, routeCode: 'ALERT', routeName: 'Synthetic arrival route', direction: 'inbound', status: 'active', originStopId: originStop, destinationStopId: campus,
    stopSequence: stopList.map((s, index) => ({ stopId: s.stopId, sequence: index + 1, isPickup: true, isDropoff: true })) } as Route;
  const geometry = arrivalGeometry(route, new Map(stopList.map(s => [s.stopId, s])))!;
  const sent: Array<{ notificationId: string; retryDevice: boolean }> = [];
  let rejectOnce = true;

  async function account(uid: string, role: 'student' | 'driver', overrides: object = {}) {
    const email = `${uid}@example.test`;
    await auth.createUser({ uid, email, password });
    await db.collection('users').doc(uid).set({ userId: uid, role, status: 'active', preferredRouteId: routeId, preferredStopId: pickup,
      notificationPreferences: { pushConsent: true, busApproaching: true, approachingMinutes: 10 }, ...overrides });
    const response = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    if (!response.ok) throw new Error('Synthetic sign-in failed');
    return (await response.json() as { idToken: string }).idToken;
  }
  async function request(path: string, token: string, method = 'GET', body?: unknown) {
    const response = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: (await response.json() as { data?: any }).data };
  }
  async function sample(source: 'esp32' | 'phone_gps', latitude: number, timestamp: number, assertAccepted = true) {
    const payload = { busId: source === 'esp32' ? espBus : mobileBus, tripId: source === 'esp32' ? espTrip : mobileTrip, latitude, longitude: 78, accuracy: 8, timestamp, source };
    const response = source === 'esp32' ? await fetch(`${base}/telemetry/location`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': deviceId, 'x-device-token': hardwareProof }, body: JSON.stringify(payload) })
      : await fetch(`${base}/driver/telemetry/location`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${driverToken}` }, body: JSON.stringify({ ...payload, installationId: installId, installationProof: mobileProof, sessionId }) });
    if (assertAccepted) expect(response.status).toBe(200);
    return response.status;
  }
  async function waitFor(predicate: () => Promise<boolean>) {
    for (let attempt = 0; attempt < 100; attempt++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 30)); }
    throw new Error('Shared emulator feed did not become ready');
  }
  async function waitForSamples(timestamp: number) {
    await waitFor(async () => { const state = await cachedArrivalSnapshot(); return state?.locations[espBus]?.timestamp === timestamp && state?.locations[mobileBus]?.timestamp === timestamp; });
  }
  const inbox = (uid: string) => db.collection('notifications').where('userId', '==', uid).where('type', '==', 'bus_approaching').get();
  const delivery = (uid: string, trip: string) => db.collection('arrivalAlertDeliveries').doc(arrivalNotificationId(uid, trip, pickup));

  beforeAll(async () => {
    assertTestFirebaseEnvironment(); expect(firebaseApp.options.projectId).toBe(TEST_FIREBASE_PROJECT);
    studentToken = await account(recipient, 'student');
    await account(retryStudent, 'student');
    otherToken = await account(wrongRoute, 'student', { preferredRouteId: 'different-route' });
    await account(optOut, 'student', { notificationPreferences: { pushConsent: true, busApproaching: false } });
    await account(wrongStop, 'student', { preferredStopId: originStop });
    await account(suspended, 'student', { status: 'suspended' });
    await account(revokedConsent, 'student');
    await account(`${prefix}-no-consent`, 'student', { notificationPreferences: { pushConsent: false, busApproaching: true } });
    driverToken = await account(driverId, 'driver');
    await registerNotificationDevice(recipient, randomUUID(), firstToken);
    await registerNotificationDevice(retryStudent, randomUUID(), retryToken);
    await registerNotificationDevice(revokedConsent, randomUUID(), mintDeviceToken());
    const batch = db.batch();
    for (const stop of stopList) batch.set(db.collection('stops').doc(stop.stopId), stop);
    batch.set(db.collection('routes').doc(routeId), route);
    batch.set(db.collection('settings').doc('transit'), { campus: { stopId: campus }, staleGpsThresholdSeconds: 180, arrivalAlertMinutes: 10 });
    batch.set(db.collection('buses').doc(espBus), { busNumber: 'ESP-TEST', status: 'active', trackingSource: 'esp32', gpsDeviceId: deviceId, currentRouteId: routeId, currentTripId: espTrip });
    batch.set(db.collection('buses').doc(mobileBus), { busNumber: 'MOBILE-TEST', status: 'active', trackingSource: 'mobile_gps', driverId, currentRouteId: routeId, currentTripId: mobileTrip });
    batch.set(db.collection('trips').doc(espTrip), { tripId: espTrip, routeId, busId: espBus, status: 'in_progress' });
    batch.set(db.collection('trips').doc(mobileTrip), { tripId: mobileTrip, routeId, busId: mobileBus, driverId, status: 'in_progress' });
    batch.set(db.collection('gpsDevices').doc(deviceId), { status: 'active', assignedBusId: espBus, deviceType: 'esp32', credentialMode: 'provisioned-v1' });
    batch.set(db.collection(gpsCredentialCollection).doc(deviceId), { tokenHash: deviceTokenHash(hardwareProof) });
    await batch.commit();
    await mobileTrackingRef(driverId).set({ generation: 1, installationId: installId, installationHash: deviceTokenHash(mobileProof),
      session: { id: sessionId, uid: driverId, busId: mobileBus, tripId: mobileTrip, startedAt: Date.now() - 60_000, expiresAt: Date.now() + 60_000 } });
    jest.spyOn(messaging, 'sendEach').mockImplementation(async messages => {
      const responses = messages.map(message => {
        const retryDevice = 'token' in message && message.token === retryToken;
        const noticeId = message.data!.notificationId;
        expect(message.data!.type).toBe('bus_approaching');
        expect(Object.keys(message.data!).sort()).toEqual(['notificationId', 'type']);
        sent.push({ notificationId: noticeId, retryDevice });
        if (retryDevice && rejectOnce && noticeId === arrivalNotificationId(retryStudent, espTrip, pickup)) {
          rejectOnce = false;
          return { success: false, error: { code: 'messaging/server-unavailable' } as any };
        }
        if (noticeId === arrivalNotificationId(recipient, mobileTrip, pickup)) return { success: false, error: { code: 'messaging/unknown-error' } as any };
        return { success: true };
      });
      return { responses, successCount: responses.filter(r => r.success).length, failureCount: responses.filter(r => !r.success).length };
    });
    const app = express(); app.use(express.json()); app.use('/api/v1', api); app.use(errorHandler);
    server = await new Promise<Server>(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    stopFeed = startTransitLocationFeed(); worker = startArrivalAlerts(0);
    await waitFor(async () => worker.ready() && !!await cachedArrivalSnapshot());
  });

  afterAll(async () => { worker?.stop(); stopFeed?.(); if (server) await new Promise<void>(resolve => server.close(() => resolve())); await closeFirebaseApp(); });

  it('uses both accepted sources, stays quiet above threshold, and durably claims concurrent alert pages', async () => {
    const now = Date.now();
    await sample('esp32', 10.003, now - 20_000);
    const firestore = jest.spyOn(db, 'collection'); firestore.mockClear();
    await sample('phone_gps', 10.003, now - 20_000);
    expect(firestore).not.toHaveBeenCalled(); firestore.mockRestore();
    await waitForSamples(now - 20_000); await worker.tick();
    await sample('esp32', 10.004, now - 10_000); await sample('phone_gps', 10.004, now - 10_000);
    await waitForSamples(now - 10_000); await worker.tick();
    expect((await inbox(recipient)).empty).toBe(true); expect(sent).toHaveLength(0);
    const previous = (await cachedArrivalSnapshot())!.locations[espBus];
    await sample('esp32', 10.0051, now);
    const concurrent = await Promise.all([sample('phone_gps', 10.0051, now, false), sample('phone_gps', 10.0051, now, false)]);
    expect(concurrent.sort()).toEqual([200, 409]);
    await waitForSamples(now);
    const latest = (await cachedArrivalSnapshot())!.locations[espBus];
    const candidate: ArrivalCandidate = { tripId: espTrip, busId: espBus, routeId, stopId: pickup, busNumber: 'ESP-TEST', trackingSource: 'esp32',
      geometry, campusId: campus, staleSeconds: 180, previous, latest, etaSeconds: 272 };
    const baseline = arrivalMetrics();
    await Promise.all([new ArrivalAlertProcessor().page(candidate), new ArrivalAlertProcessor().page(candidate)]);
    expect((await inbox(recipient)).size).toBe(1);
    expect((await inbox(revokedConsent)).size).toBe(1);
    // Recheck consent at dispatch, after an inbox was already persisted while eligible.
    await db.collection('users').doc(revokedConsent).update({ 'notificationPreferences.pushConsent': false });
    await worker.tick(); // The mobile alert is discovered and dispatched automatically from the shared feed.
    expect((await inbox(recipient)).size).toBe(2);
    expect((await inbox(retryStudent)).size).toBe(2);
    for (const uid of [wrongRoute, wrongStop, suspended, optOut, `${prefix}-no-consent`]) expect((await inbox(uid)).empty).toBe(true);
    expect(sent).toHaveLength(4);
    expect(sent.some(message => message.notificationId === arrivalNotificationId(revokedConsent, espTrip, pickup))).toBe(false);
    expect((await inbox(revokedConsent)).size).toBe(1);
    expect((await delivery(recipient, mobileTrip).get()).get('state')).toBe('uncertain');
    const read = await request('/me/notifications', studentToken);
    expect(read.data.unreadCount).toBe(2);
    const noticeId = arrivalNotificationId(recipient, espTrip, pickup);
    expect(await request(`/me/notifications/${noticeId}/tracking`, studentToken)).toMatchObject({ status: 200, data: { busId: espBus, routeId } });
    expect((await request(`/me/notifications/${noticeId}/tracking`, otherToken)).status).toBe(404);
    expect((await request(`/me/notifications/${noticeId}`, studentToken, 'PATCH', { read: true })).status).toBe(200);
    const retry = delivery(retryStudent, espTrip);
    const retryRecord = await retry.get(); expect(retryRecord.get('state')).toBe('retryable'); expect(retryRecord.get('nextAttemptAt')).toBeGreaterThan(Date.now() + 50_000);
    // Simulate the durable due time, without waiting a minute or weakening the production backoff.
    await retry.update({ nextAttemptAt: Date.now() - 1 });
    const restarted = new ArrivalAlertProcessor();
    await restarted.page(candidate);
    await restarted.drain(new Map([[arrivalWindowId(espTrip, pickup), candidate]]));
    expect(sent).toHaveLength(5); expect(sent.at(-1)).toEqual({ notificationId: arrivalNotificationId(retryStudent, espTrip, pickup), retryDevice: true });
    expect((await retry.get()).get('state')).toBe('done');
    await restarted.page(candidate); await restarted.drain(new Map([[arrivalWindowId(espTrip, pickup), candidate]]));
    expect(sent).toHaveLength(5); expect((await request('/me/notifications', studentToken)).data.unreadCount).toBe(1);
    const end = arrivalMetrics();
    process.stdout.write(`Arrival bounded-work counters: ${JSON.stringify(Object.fromEntries(Object.keys(end).map(key => [key, end[key as keyof typeof end] - baseline[key as keyof typeof baseline]])))}\n`);
  });

  it('normalizes legacy timing and suppresses tracking navigation after trip completion', async () => {
    expect((await request('/me', studentToken)).data.notificationPreferences.approachingMinutes).toBe(5);
    // Allow this contract regression to run independently of the end-to-end delivery test.
    const noticeId = arrivalNotificationId(recipient, espTrip, pickup);
    const notice = db.collection('notifications').doc(noticeId);
    if (!(await notice.get()).exists) {
      const batch = db.batch();
      batch.create(notice, { notificationId: noticeId, userId: recipient, type: 'bus_approaching', title: 'Synthetic arrival', message: 'Synthetic arrival',
        relatedTripId: espTrip, relatedRouteId: routeId, relatedBusId: espBus, relatedStopId: pickup, isRead: false, createdAt: new Date().toISOString() });
      batch.create(db.collection('arrivalAlertWindows').doc(arrivalWindowId(espTrip, pickup)), { finished: true, tripId: espTrip, stopId: pickup });
      batch.create(delivery(recipient, espTrip), { state: 'done', userId: recipient });
      await batch.commit();
    }
    expect((await request(`/me/notifications/${noticeId}/tracking`, studentToken)).status).toBe(200);
    expect((await request('/me/notification-preferences', studentToken)).data).toMatchObject({ campusArrivalMinutes: 5, studentArrivalMinutes: 5 });
    expect((await request('/me/notification-preferences', studentToken, 'PATCH', { busApproaching: false })).data).toMatchObject({ busApproaching: false, studentArrivalMinutes: 5 });
    expect((await db.collection('users').doc(recipient).get()).get('notificationPreferences.approachingMinutes')).toBe(5);
    await db.collection('trips').doc(espTrip).update({ status: 'completed' });
    expect((await request(`/me/notifications/${arrivalNotificationId(recipient, espTrip, pickup)}/tracking`, studentToken)).status).toBe(404);
    const privateDocs = [`arrivalAlertWindows/${arrivalWindowId(espTrip, pickup)}`, `arrivalAlertDeliveries/${arrivalNotificationId(recipient, espTrip, pickup)}`];
    for (const path of privateDocs) {
      const denied = await fetch(`http://127.0.0.1:8080/v1/projects/${TEST_FIREBASE_PROJECT}/databases/(default)/documents/${path}`, { headers: { authorization: `Bearer ${studentToken}` } });
      expect(denied.status).toBe(403);
    }
  });

  it('bounds recipient pages and suppresses a queued push after the boarding stop is passed', async () => {
    const routePage = `${prefix}-page-route`, busId = `${prefix}-page-bus`, tripId = `${prefix}-page-trip`, gpsId = `${prefix}-page-device`;
    const pageRoute = { ...route, routeId: routePage };
    const batch = db.batch();
    batch.set(db.collection('routes').doc(routePage), pageRoute);
    batch.set(db.collection('buses').doc(busId), { busNumber: 'PAGING', status: 'active', trackingSource: 'esp32', gpsDeviceId: gpsId, currentRouteId: routePage, currentTripId: tripId });
    batch.set(db.collection('trips').doc(tripId), { tripId, busId, routeId: routePage, status: 'in_progress' });
    batch.set(db.collection('gpsDevices').doc(gpsId), { deviceType: 'esp32', assignedBusId: busId, status: 'active' });
    const audience = Array.from({ length: 21 }, (_, i) => `${prefix}-page-${String(i).padStart(2, '0')}`);
    await Promise.all(audience.map(uid => auth.createUser({ uid, email: `${uid}@example.test`, password })));
    for (const uid of audience) batch.set(db.collection('users').doc(uid), { role: 'student', status: 'active', preferredRouteId: routePage, preferredStopId: pickup,
      notificationPreferences: { pushConsent: true, busApproaching: true } });
    await batch.commit();
    await registerNotificationDevice(audience[0], randomUUID(), mintDeviceToken());
    const now = Date.now();
    const latest: LiveLocation = { busId, tripId, source: 'esp32', deviceId: gpsId, latitude: 10.0051, longitude: 78, accuracy: 8, timestamp: now, serverTimestamp: now };
    const previous = { ...latest, latitude: 10.004, timestamp: now - 10_000, serverTimestamp: now - 10_000 };
    await rtdb.ref(`liveLocations/${busId}`).set(latest); // Accepted-location fixture for the paging test.
    const candidate: ArrivalCandidate = { tripId, busId, routeId: routePage, stopId: pickup, busNumber: 'PAGING', trackingSource: 'esp32', geometry: arrivalGeometry(pageRoute, new Map(stopList.map(s => [s.stopId, s])))!, campusId: campus, staleSeconds: 180, previous, latest, etaSeconds: 272 };
    const processor = new ArrivalAlertProcessor();
    const count = () => db.collection('notifications').where('relatedTripId', '==', tripId).get();
    await processor.page(candidate); expect((await count()).size).toBe(20);
    await processor.page(candidate); expect((await count()).size).toBe(21);
    await rtdb.ref(`liveLocations/${busId}`).set({ ...latest, latitude: 10.036, timestamp: now + 1000, serverTimestamp: now + 1000 });
    const before = sent.length;
    await processor.drain(new Map([[arrivalWindowId(tripId, pickup), candidate]]));
    expect(sent).toHaveLength(before);
  });
});
