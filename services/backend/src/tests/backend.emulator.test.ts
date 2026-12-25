import express from 'express';
import { AddressInfo } from 'net';
import { Server } from 'http';
import { randomUUID } from 'crypto';
import { Announcement, COLLECTIONS, ETAResult, OperationalReport, Route, RouteSummary, RTDB_PATHS, TransitSettings, Trip } from '@captain-campus/shared_types';
import { closeFirebaseApp, firebaseApp, auth, db, messaging, rtdb } from '../config/firebase';
import { assertTestFirebaseEnvironment, TEST_FIREBASE_HOSTS, TEST_FIREBASE_PROJECT } from '../config/testFirebase';
import { errorHandler } from '../middleware/errorHandler';
import api from '../routes';
import { registerNotificationDevice, installationCollection } from '../services/notificationDevices';
import { reportingWindow } from '../utils/reportPeriod';
import { operationalPdf } from '../utils/operationalPdf';
import { readStudentXlsx } from './readStudentXlsx';

const integration = process.env.CAPTAIN_CAMPUS_INTEGRATION === '1' ? describe : describe.skip;
integration('Captain Campus loopback Firebase contracts', () => {
  const fixture = randomUUID();
  const routeId = `route-${fixture}`;
  const stopIds = [1, 2, 3, 4].map((n) => `stop-${n}-${fixture}`);
  const busId = `bus-${fixture}`;
  const otherBusId = `second-bus-${fixture}`;
  const deviceId = `device-${fixture}`;
  const deviceToken = `synthetic-${fixture}`;
  const tripId = `trip-${fixture}`;
  let server: Server | undefined;
  let origin: string;
  let adminToken: string;
  let studentToken: string;
  let otherToken: string;
  let studentId: string;
  let otherId: string;
  const stops = stopIds.map((stopId, index) => ({
    stopId, sequence: index + 1, scheduledOffset: index * 5, isPickup: index !== 2, isDropoff: true,
  }));

  async function createAccount(prefix: string, role: string, preferredRouteId?: string, preferredStopId?: string, seedProfile = true) {
    const response = await fetch(
      `http://${TEST_FIREBASE_HOSTS.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`,
      { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: `${prefix}-${fixture}@example.test`, password: 'synthetic-password', returnSecureToken: true }) }
    );
    if (!response.ok) throw new Error(`Auth emulator sign-up failed (${response.status})`);
    const { idToken, localId } = await response.json() as { idToken: string; localId: string };
    if (seedProfile) {
      await db.collection(COLLECTIONS.USERS).doc(localId).set({
        role, status: 'active',
        ...(preferredRouteId ? { preferredRouteId, preferredStopId } : {}),
        notificationPreferences: { announcements: true, pushConsent: true },
      });
      if (role === 'student') await registerNotificationDevice(localId, randomUUID(), `synthetic-token-${prefix}-${fixture}`);
    }
    return { idToken, localId };
  }

  async function request<T = unknown>(path: string, token?: string, method = 'GET', body?: unknown, headers?: Record<string, string>) {
    const response = await fetch(`${origin}/api/v1${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() as { data: T } };
  }

  beforeAll(async () => {
    assertTestFirebaseEnvironment();
    expect(firebaseApp.options.projectId).toBe(TEST_FIREBASE_PROJECT);
    // Use the emulator APIs rather than probing unsupported root URLs. The
    // synthetic signup and seeded RTDB/Firestore requests verify connectivity.
    jest.spyOn(messaging, 'sendEachForMulticast').mockImplementation(async ({ tokens }) => ({
      successCount: tokens.length, failureCount: 0, responses: tokens.map(() => ({ success: true })),
    }));
    ({ idToken: adminToken } = await createAccount('admin', 'admin'));
    ({ idToken: studentToken, localId: studentId } = await createAccount('student', 'student', routeId, stopIds[1]));
    ({ idToken: otherToken, localId: otherId } = await createAccount('other', 'student'));
    const batch = db.batch();
    stopIds.forEach((id, index) => batch.set(db.collection(COLLECTIONS.STOPS).doc(id), {
      stopId: id, name: index === 3 ? 'Synthetic campus' : `Synthetic stop ${index + 1}`,
      latitude: 10 + index * 0.01, longitude: 78, status: 'active',
    }));
    batch.set(db.collection(COLLECTIONS.ROUTES).doc(routeId), {
      routeId, routeCode: 'DEMO-R01', routeName: 'Synthetic route', status: 'active', direction: 'inbound',
      originStopId: stopIds[0], destinationStopId: stopIds[3], stopSequence: stops, estimatedDuration: 15,
    });
    batch.set(db.collection(COLLECTIONS.BUSES).doc(busId), { busId, busNumber: 'DEMO', gpsDeviceId: deviceId });
    batch.set(db.collection(COLLECTIONS.BUSES).doc(otherBusId), { busId: otherBusId, busNumber: 'DEMO2' });
    batch.set(db.collection(COLLECTIONS.TRIPS).doc(tripId), { tripId, routeId, busId, status: 'in_progress' });
    batch.set(db.collection(COLLECTIONS.GPS_DEVICES).doc(deviceId), {
      assignedBusId: busId, token: deviceToken, status: 'active',
    });
    await batch.commit();
    const app = express();
    app.use(express.json());
    app.use('/api/v1', api);
    app.use(errorHandler);
    server = await new Promise<Server>((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 30000);

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await closeFirebaseApp();
  });

  it('persists ordered assignments and metadata, and keeps the list a summary', async () => {
    const order = [0, 2, 1, 3];
    const stopSequence = order.map((index, position) => ({ stopId: stopIds[index], sequence: position + 1 })).reverse();
    expect((await request(`/admin/routes/${routeId}`, adminToken, 'PATCH', { stopSequence })).status).toBe(200);
    const detail = await request<Route>(`/routes/${routeId}`, studentToken);
    expect(detail.body.data.stopSequence).toEqual(order.map((index, position) => ({ ...stops[index], sequence: position + 1 })));
    const list = await request<RouteSummary[]>('/routes', studentToken);
    const summary = list.body.data.find((route) => route.routeId === routeId);
    expect(summary?.stopCount).toBe(4);
    expect(summary).not.toHaveProperty('stopSequence');
  });

  it('rejects duplicate, nonexistent, discontinuous, and inconsistent assignments', async () => {
    for (const [patch, code] of [
      [{ stopSequence: [{ ...stops[0] }, { ...stops[3], stopId: stops[0].stopId, sequence: 2 }] }, 'DUPLICATE_ROUTE_STOP'],
      [{ stopSequence: stops.map((stop, i) => i === 1 ? { ...stop, stopId: 'missing-stop' } : stop) }, 'INVALID_ROUTE_STOP'],
      [{ stopSequence: stops.map((stop, i) => i === 1 ? { ...stop, sequence: 5 } : stop) }, 'INVALID_SEQUENCE_CONTINUITY'],
      [{ destinationStopId: stopIds[1] }, 'INVALID_DESTINATION_STOP'],
    ] as const) {
      const result = await request(`/admin/routes/${routeId}`, adminToken, 'PATCH', patch);
      expect(result).toMatchObject({ status: 400, body: { error: { code } } });
    }
  });

  it('returns settings defaults and restricts admin access', async () => {
    expect((await request('/admin/settings')).status).toBe(401);
    expect((await request('/admin/settings', studentToken)).status).toBe(403);
    expect((await request('/settings/public', studentToken)).body.data).toEqual({
      maxWalkingDistanceMeters: 800, maxWaitingMinutes: 15, staleGpsThresholdSeconds: 180,
      arrivalAlertMinutes: 5, campus: null,
    });
  });

  it('validates and persists settings without exposing private fields', async () => {
    expect((await request('/admin/settings', adminToken, 'PATCH', { maxWaitingMinutes: -1 })).status).toBe(400);
    expect((await request('/admin/settings', adminToken, 'PATCH', { unknown: true })).status).toBe(400);
    expect((await request('/admin/settings', adminToken, 'PATCH', { arrivalAlertMinutes: 7 })).status).toBe(400);
    const saved = await request('/admin/settings', adminToken, 'PATCH', {
      maxWalkingDistanceMeters: 950, arrivalAlertMinutes: 5, simulationEnabled: true,
      campus: { stopId: stopIds[3], name: 'Synthetic campus', latitude: 10.03, longitude: 78 },
    });
    expect(saved.status).toBe(200);
    const stored = (await db.collection('settings').doc('transit').get()).data();
    expect(stored).toMatchObject({ maxWalkingDistanceMeters: 950, arrivalAlertMinutes: 5, simulationEnabled: true });
    expect((await request('/admin/settings', adminToken)).body.data).toMatchObject(stored!);
    expect((await request<TransitSettings>('/settings/public', studentToken)).body.data.simulationEnabled).toBeUndefined();
  });

  const announcement = { title: 'Synthetic notice', message: 'Test announcement only', severity: 'info' };

  it('publishes a general announcement with omitted optional fields', async () => {
    const result = await request<Announcement>('/admin/announcements', adminToken, 'POST', announcement);
    expect(result).toMatchObject({ status: 201, body: { data: {
      affectedRouteIds: [], affectedStopIds: [], deliveryStatus: 'sent', fcmSent: true,
    } } });
    const stored = await db.collection(COLLECTIONS.ANNOUNCEMENTS).doc(result.body.data.announcementId).get();
    expect(stored.get('publishAt')).toBeUndefined();
    expect(stored.get('fcmSent')).toBe(true);
  });

  it('rejects unknown announcement targets without dispatch', async () => {
    jest.mocked(messaging.sendEachForMulticast).mockClear();
    const result = await request('/admin/announcements', adminToken, 'POST', { ...announcement, affectedStopIds: ['missing-stop'] });
    expect(result).toMatchObject({ status: 400, body: { error: { code: 'INVALID_ANNOUNCEMENT_TARGET' } } });
    expect(messaging.sendEachForMulticast).not.toHaveBeenCalled();
  });

  it('restricts targeted delivery and visibility to students matching both categories', async () => {
    jest.mocked(messaging.sendEachForMulticast).mockClear();
    const result = await request<Announcement>('/admin/announcements', adminToken, 'POST', {
      ...announcement, affectedRouteIds: [routeId], affectedStopIds: [stopIds[1]],
    });
    expect(result.status).toBe(201);
    const announcementId = result.body.data.announcementId;
    expect(messaging.sendEachForMulticast).toHaveBeenCalledWith(expect.objectContaining({
      tokens: [`synthetic-token-student-${fixture}`],
    }));
    const inbox = await db.collection(COLLECTIONS.NOTIFICATIONS).where('data.announcementId', '==', announcementId).get();
    expect(inbox.docs.map((doc) => doc.get('userId'))).toEqual([studentId]);
    expect(inbox.docs.map((doc) => doc.get('userId'))).not.toContain(otherId);
    expect((await request('/announcements', studentToken)).body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ announcementId })])
    );
    expect((await request(`/announcements?routeId=${routeId}`, otherToken)).body.data).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ announcementId })])
    );
  });

  it('preserves publication when stubbed FCM fails', async () => {
    jest.mocked(messaging.sendEachForMulticast).mockRejectedValueOnce(new Error('synthetic transport failure'));
    const result = await request('/admin/announcements', adminToken, 'POST', announcement);
    expect(result).toMatchObject({ status: 201, body: { data: {
      status: 'published', fcmSent: false, deliveryStatus: 'failed',
    } } });
  });

  it('distinguishes stale and unavailable telemetry without a numeric ETA', async () => {
    const path = `/eta?routeId=${routeId}&stopId=${stopIds[3]}`;
    const missing = await request<ETAResult[]>(path, studentToken);
    expect(missing.body.data[0]).toMatchObject({ etaMinutes: null, telemetryStatus: 'unavailable' });
    await rtdb.ref(RTDB_PATHS.BUS_LOCATION(busId)).set({ tripId, latitude: 10, longitude: 78, timestamp: Date.now() - 240000 });
    const stale = await request<ETAResult[]>(path, studentToken);
    expect(stale.body.data[0]).toMatchObject({ etaMinutes: null, telemetryStatus: 'stale', isStale: true });
  });

  it('rejects nonexistent routes and stops outside the requested route', async () => {
    const outside = `outside-${fixture}`;
    await db.collection(COLLECTIONS.STOPS).doc(outside).set({ stopId: outside });
    expect((await request(`/eta?routeId=missing&stopId=${stopIds[0]}`, studentToken)).status).toBe(404);
    expect((await request(`/eta?routeId=${routeId}&stopId=missing`, studentToken)).status).toBe(404);
    expect(await request(`/eta?routeId=${routeId}&stopId=${outside}`, studentToken)).toMatchObject({
      status: 400, body: { error: { code: 'STOP_NOT_ON_ROUTE' } },
    });
  });

  it('rejects unauthorized device telemetry and validates payload and timestamps', async () => {
    const payload = { busId, latitude: 10, longitude: 78, timestamp: Date.now(), source: 'gps_device' };
    const path = '/telemetry/location';
    const headers = { 'x-device-id': deviceId, 'x-device-token': deviceToken };
    expect((await request(path, undefined, 'POST', payload)).status).toBe(401);
    expect((await request(path, undefined, 'POST', payload, { ...headers, 'x-device-token': 'invalid' })).status).toBe(401);
    expect((await request(path, undefined, 'POST', { ...payload, busId: otherBusId }, headers)).status).toBe(403);
    expect((await request(path, undefined, 'POST', { ...payload, latitude: 100 }, headers)).status).toBe(400);
    expect((await request(path, undefined, 'POST', { ...payload, timestamp: Date.now() - 600000 }, headers)).status).toBe(400);
    expect((await request(path, undefined, 'POST', payload, headers)).status).toBe(200);
    expect((await rtdb.ref(RTDB_PATHS.BUS_LOCATION(busId)).once('value')).val()).toMatchObject({ busId, deviceId });
    const result = await request<ETAResult[]>(`/eta?routeId=${routeId}&stopId=${stopIds[3]}`, studentToken);
    expect(result.body.data[0]).toMatchObject({ telemetryStatus: 'fresh', isLiveEstimate: true, etaMinutes: expect.any(Number) });
  });

  it('validates trip associations and preserves scheduled, active and completed transitions', async () => {
    const driverId = `trip-driver-${fixture}`;
    await db.collection(COLLECTIONS.BUSES).doc(otherBusId).update({ status: 'active', currentRouteId: routeId });
    const driver = db.collection(COLLECTIONS.DRIVERS).doc(driverId);
    await driver.set({ driverId, name: 'Synthetic driver', status: 'active', currentBusId: busId });
    const input = { busId: otherBusId, driverId, routeId, scheduledStart: new Date().toISOString() };

    expect(await request('/admin/trips', adminToken, 'POST', { ...input, routeId: '' })).toMatchObject({
      status: 400, body: { error: { code: 'VALIDATION_ERROR' } },
    });
    expect(await request('/admin/trips', adminToken, 'POST', input)).toMatchObject({
      status: 400, body: { error: { code: 'DRIVER_BUS_MISMATCH' } },
    });
    await driver.update({ currentBusId: otherBusId });
    const created = await request<Trip>('/admin/trips', adminToken, 'POST', input);
    expect(created).toMatchObject({ status: 201, body: { data: { status: 'scheduled', busId: otherBusId, driverId, routeId } } });
    const tripPath = `/admin/trips/${created.body.data.tripId}`;
    const listing = async (status: string) =>
      (await request<{ items: Trip[] }>(`/admin/trips?status=${status}`, adminToken)).body.data.items;
    expect(await listing('scheduled')).toEqual(expect.arrayContaining([expect.objectContaining({ tripId: created.body.data.tripId })]));
    expect((await request(`${tripPath}/end`, adminToken, 'PATCH')).status).toBe(400);
    expect(await request(`${tripPath}/start`, adminToken, 'PATCH')).toMatchObject({
      status: 200, body: { data: { status: 'in_progress' } },
    });
    expect((await listing('in_progress')).some((trip) => trip.tripId === created.body.data.tripId)).toBe(true);
    expect((await listing('scheduled')).some((trip) => trip.tripId === created.body.data.tripId)).toBe(false);
    expect((await request(`${tripPath}/start`, adminToken, 'PATCH')).status).toBe(400);
    expect(await request(`${tripPath}/end`, adminToken, 'PATCH')).toMatchObject({
      status: 200, body: { data: { status: 'completed' } },
    });
    expect((await listing('in_progress')).some((trip) => trip.tripId === created.body.data.tripId)).toBe(false);
    expect((await listing('completed')).some((trip) => trip.tripId === created.body.data.tripId)).toBe(true);
  });

  it('keeps boarding preferences private, rejects the campus and supports change and clear', async () => {
    await Promise.all(stopIds.map((stopId, index) => db.collection(COLLECTIONS.STOPS).doc(stopId).update({
      status: 'active', name: index === 3 ? 'Synthetic KRCT' : `Synthetic stop ${index + 1}`,
    })));
    const eligible = await request<string[]>('/boarding-stops', studentToken);
    expect(eligible.body.data).toEqual(expect.arrayContaining([stopIds[0], stopIds[1]]));
    expect(eligible.body.data).not.toContain(stopIds[3]);
    expect((await request('/me/preferred-stop', studentToken, 'PATCH', { preferredStopId: stopIds[3] })).status).toBe(400);
    expect((await request('/me/preferred-stop', studentToken, 'PATCH', { preferredStopId: 'missing-stop' })).status).toBe(404);
    expect((await request('/me/preferred-stop', adminToken, 'PATCH', { preferredStopId: stopIds[0] })).status).toBe(403);
    for (const preferredStopId of [stopIds[0], stopIds[1], null]) {
      expect(await request('/me/preferred-stop', studentToken, 'PATCH', { preferredStopId })).toMatchObject({
        status: 200, body: { data: { preferredStopId } },
      });
      expect((await db.collection(COLLECTIONS.USERS).doc(studentId).get()).get('preferredStopId')).toBe(preferredStopId);
      const other = await request<{ preferredStopId?: string }>('/me', otherToken);
      expect(other.body.data.preferredStopId).toBeUndefined();
    }
  });

  it('provisions an isolated GPS device and enforces heartbeat, assignment, ordering and trip state', async () => {
    const secureBus = `registry-bus-${fixture}`;
    const spareBus = `spare-bus-${fixture}`;
    const secureDevice = `registered-${fixture}`;
    const secureTrip = `tracked-${fixture}`;
    const driver = `tracking-driver-${fixture}`;
    const alternateStop = `alternate-stop-${fixture}`;
    const alternateRoute = `alternate-route-${fixture}`;
    const alternateTrip = `alternate-trip-${fixture}`;
    await Promise.all([secureBus, spareBus].map((busId) => db.collection(COLLECTIONS.BUSES).doc(busId).set({
      busId, busNumber: 'Synthetic shuttle', status: 'active', currentRouteId: busId === secureBus ? routeId : alternateRoute,
    })));
    await db.collection(COLLECTIONS.STOPS).doc(alternateStop).set({
      stopId: alternateStop, name: 'Synthetic alternate pickup', latitude: 10.001, longitude: 78, status: 'active',
    });
    await db.collection(COLLECTIONS.ROUTES).doc(alternateRoute).set({
      routeId: alternateRoute, routeCode: 'DEMO-R02', routeName: 'Synthetic alternate route',
      status: 'active', direction: 'inbound', originStopId: alternateStop, destinationStopId: stopIds[3],
      stopSequence: [
        { ...stops[0], stopId: alternateStop },
        { ...stops[3], sequence: 2 },
      ],
    });
    await db.collection(COLLECTIONS.TRIPS).doc(alternateTrip).set({
      tripId: alternateTrip, busId: spareBus, routeId: alternateRoute, status: 'in_progress',
      actualStart: new Date(Date.now() - 600_000).toISOString(),
    });
    await db.collection(COLLECTIONS.DRIVERS).doc(driver).set({ driverId: driver });
    await db.collection(COLLECTIONS.TRIPS).doc(secureTrip).set({
      tripId: secureTrip, busId: secureBus, routeId, driverId: driver, status: 'scheduled',
      scheduledStart: new Date().toISOString(),
    });
    const registry = '/admin/gps-devices';
    const input = { deviceId: secureDevice, displayName: 'Synthetic GPS', deviceType: 'simulator',
      assignedBusId: secureBus, firmwareVersion: 'test', reportingIntervalSeconds: 10, enabled: true };
    expect((await request(registry, studentToken)).status).toBe(403);
    const created = await request<{ provisioningToken: string }>(registry, adminToken, 'POST', input);
    expect(created.status).toBe(201);
    expect(typeof created.body.data.provisioningToken).toBe('string');
    expect((await request(registry, adminToken, 'POST', input)).status).toBe(409);
    const headers = { 'x-device-id': secureDevice, 'x-device-token': created.body.data.provisioningToken };
    const payload = { busId: secureBus, source: 'simulator', latitude: 10, longitude: 78 };
    const ingest = (timestamp: number) => request('/telemetry/location', undefined, 'POST', { ...payload, timestamp }, headers);
    const locations = () => request<Record<string, { isStale: boolean; timestamp: number; source: string }>>('/transit/locations', studentToken);
    const devices = async () => (await request<Array<{ deviceId: string }>>(registry, adminToken)).body.data
      .find((device) => device.deviceId === secureDevice);
    expect(await devices()).toMatchObject({ connectivity: 'unavailable', lastSeenAt: null });
    expect(await devices()).not.toHaveProperty('provisioningToken');
    expect(await devices()).not.toHaveProperty('tokenHash');
    expect((await locations()).body.data[secureBus]).toBeUndefined();
    const studentTrips = async () => (await request<Trip[]>(`/transit/trips?routeId=${routeId}`, studentToken)).body.data;
    expect(await studentTrips()).toEqual(expect.arrayContaining([expect.objectContaining({ tripId: secureTrip, status: 'scheduled' })]));
    expect((await request('/admin/trips/' + secureTrip + '/start', adminToken, 'PATCH')).status).toBe(200);
    expect(await studentTrips()).toEqual(expect.arrayContaining([expect.objectContaining({ tripId: secureTrip, status: 'in_progress' })]));
    expect((await locations()).body.data[secureBus]).toBeUndefined();
    expect((await request('/telemetry/location', undefined, 'POST', { ...payload, timestamp: Date.now() },
      { ...headers, 'x-device-token': 'invalid' })).status).toBe(401);
    expect((await request('/telemetry/location', undefined, 'POST', { ...payload, busId: spareBus, timestamp: Date.now() }, headers)).status).toBe(403);
    expect((await ingest(Date.now() - 240_000)).status).toBe(200);
    expect((await locations()).body.data[secureBus]).toMatchObject({ isStale: true, source: 'simulator' });
    const fresh = Date.now();
    expect((await ingest(fresh)).status).toBe(200);
    expect(await devices()).toMatchObject({ connectivity: 'fresh', lastSeenAt: expect.any(Number) });
    expect((await ingest(fresh - 1000)).status).toBe(409);
    expect((await locations()).body.data[secureBus]).toMatchObject({ isStale: false, timestamp: fresh });
    const estimate = await request<ETAResult[]>(`/eta?routeId=${routeId}&stopId=${stopIds[1]}`, studentToken);
    expect(estimate.body.data).toEqual(expect.arrayContaining([
      expect.objectContaining({ busId: secureBus, etaMinutes: expect.any(Number), isSimulated: true }),
    ]));
    const adviceInput = { preferredStopId: stopIds[1], studentLatitude: 10, studentLongitude: 78 };
    const advice = await request<{ recommendations: Array<{ busId: string }> }>('/missed-bus', studentToken, 'POST',
      { ...adviceInput, preferredRouteId: routeId });
    expect(advice).toMatchObject({ status: 200, body: { data: {
      recommendations: expect.arrayContaining([expect.objectContaining({ busId: secureBus, simulated: true })]),
      walkingRouteVerified: false,
    } } });
    const networkAdvice = await request<{ nearbyStops: Array<{ stopId: string }>; recommendations: Array<{ busId: string }> }>(
      '/missed-bus', studentToken, 'POST', adviceInput);
    expect(networkAdvice.status).toBe(200);
    expect(networkAdvice.body.data.nearbyStops).toEqual(expect.arrayContaining([
      expect.objectContaining({ stopId: alternateStop, distanceMeters: expect.any(Number) }),
    ]));
    expect(networkAdvice.body.data.nearbyStops.map((stop) => stop.stopId)).not.toContain(stopIds[3]);
    expect(networkAdvice.body.data.recommendations.map((entry) => entry.busId)).not.toContain(spareBus);
    expect(await request('/missed-bus', studentToken, 'POST', { ...adviceInput, preferredRouteId: alternateRoute }))
      .toMatchObject({ status: 400, body: { error: { code: 'STOP_NOT_ON_ROUTE' } } });
    expect((await request('/admin/trips/' + secureTrip + '/end', adminToken, 'PATCH')).status).toBe(200);
    expect((await locations()).body.data[secureBus]).toBeUndefined();
    expect(await studentTrips()).toEqual(expect.arrayContaining([expect.objectContaining({ tripId: secureTrip, status: 'completed' })]));
    expect((await request(registry + '/' + secureDevice, adminToken, 'PATCH', { assignedBusId: spareBus })).status).toBe(200);
    expect((await ingest(Date.now() + 1)).status).toBe(403);
    expect((await request(registry + '/' + secureDevice, adminToken, 'PATCH', { enabled: false })).status).toBe(200);
    expect((await request('/telemetry/location', undefined, 'POST', { ...payload, busId: spareBus, timestamp: Date.now() }, headers)).status).toBe(401);
    expect(await devices()).toMatchObject({ connectivity: 'disabled' });
  });

  it('keeps raw telemetry and GPS registry server-only while student tracking uses the API', async () => {
    const url = new URL(`http://${TEST_FIREBASE_HOSTS.FIREBASE_DATABASE_EMULATOR_HOST}/liveLocations.json`);
    url.searchParams.set('ns', `${TEST_FIREBASE_PROJECT}-default-rtdb`);
    const denied = await fetch(url);
    expect([401, 403]).toContain(denied.status);
    url.searchParams.set('auth', studentToken);
    expect([401, 403]).toContain((await fetch(url)).status);
    url.searchParams.set('auth', adminToken);
    expect([401, 403]).toContain((await fetch(url)).status);
    url.pathname = `/liveLocations/denied-${fixture}.json`;
    url.searchParams.set('auth', studentToken);
    const write = await fetch(url, { method: 'PUT', body: JSON.stringify({ synthetic: true }) });
    expect([401, 403]).toContain(write.status);
    const registry = `http://${TEST_FIREBASE_HOSTS.FIRESTORE_EMULATOR_HOST}/v1/projects/${TEST_FIREBASE_PROJECT}/databases/(default)/documents/gpsDevices/${deviceId}`;
    expect((await fetch(registry, { headers: { authorization: `Bearer ${adminToken}` } })).status).toBe(403);
    expect((await request('/admin/gps-devices', adminToken)).status).toBe(200);
    expect((await request('/transit/locations', studentToken)).status).toBe(200);
  });

  it('prevents ordinary admins from elevating roles or retaining direct rule privileges when suspended', async () => {
    const operator = await createAccount('rules-admin', 'admin');
    const student = await createAccount('rules-student', 'student');
    const users = `http://${TEST_FIREBASE_HOSTS.FIRESTORE_EMULATOR_HOST}/v1/projects/${TEST_FIREBASE_PROJECT}/databases/(default)/documents/users`;
    const headers = { authorization: `Bearer ${operator.idToken}`, 'content-type': 'application/json' };
    const promote = await fetch(`${users}/${operator.localId}?updateMask.fieldPaths=role`, {
      method: 'PATCH', headers, body: JSON.stringify({ fields: { role: { stringValue: 'super_admin' } } }),
    });
    expect(promote.status).toBe(403);
    expect((await fetch(`${users}/${operator.localId}`, { headers })).status).toBe(200);
    expect((await fetch(`${users}/${student.localId}`, { headers })).status).toBe(403);
    const consent = await fetch(`${users}/${student.localId}?updateMask.fieldPaths=notificationPreferences.pushConsent`, {
      method: 'PATCH', headers,
      body: JSON.stringify({ fields: { notificationPreferences: { mapValue: { fields: {
        pushConsent: { booleanValue: false },
      } } } } }),
    });
    expect(consent.status).toBe(403);
    const studentHeaders = { authorization: `Bearer ${student.idToken}`, 'content-type': 'application/json' };
    expect((await fetch(`${users}/${student.localId}`, { headers: studentHeaders })).status).toBe(200);
    const identity = await fetch(`${users}/${student.localId}?updateMask.fieldPaths=userId`, {
      method: 'PATCH', headers: studentHeaders, body: JSON.stringify({ fields: { userId: { stringValue: 'foreign-id' } } }),
    });
    expect(identity.status).toBe(403);
    await db.collection(COLLECTIONS.USERS).doc(student.localId).update({ sessionRevokedAt: Math.floor(Date.now() / 1000) });
    expect((await fetch(`${users}/${student.localId}`, { headers: studentHeaders })).status).toBe(403);
    expect((await request('/me', student.idToken)).status).toBe(401);
    await db.collection(COLLECTIONS.USERS).doc(operator.localId).update({ status: 'suspended' });
    expect((await fetch(`${users}/${student.localId}`, { headers })).status).toBe(403);
  });

  it('rejects an explicitly revoked synthetic admin Firebase session', async () => {
    const operator = await createAccount('revoked-admin', 'admin');
    expect((await request('/me', operator.idToken)).status).toBe(200);
    // Auth timestamps use seconds. Separate sign-in and revocation epochs.
    await new Promise(resolve => setTimeout(resolve, 1100));
    await auth.revokeRefreshTokens(operator.localId);
    expect((await request('/me', operator.idToken)).status).toBe(401);
  });

  it('shows registered student profiles and preferred stops in an admin-only directory and filtered CSV', async () => {
    const existingStudents = await db.collection(COLLECTIONS.USERS).where('role', '==', 'student').get();
    // The preferred-stop API requires a configured campus even when this test runs alone.
    await db.collection('settings').doc('transit').set({
      campus: { stopId: stopIds[3], name: 'Synthetic campus', latitude: 10.03, longitude: 78 },
    }, { merge: true });
    const account = await createAccount('directory', 'student', undefined, undefined, false);
    const name = '\u00c9la, "Transit"\nStudent';
    const roll = '=1+1';
    const registration = await request('/auth/register-profile', account.idToken, 'POST', { name, studentId: roll, preferredRouteId: routeId });
    expect(registration.status).toBe(201);
    expect((await request('/me/notification-preferences', account.idToken)).body.data).toMatchObject({
      studentArrivalMinutes: 5, campusArrivalMinutes: 5,
    });
    expect((await request('/me/preferred-stop', account.idToken, 'PATCH', { preferredStopId: stopIds[0] })).status).toBe(200);
    expect((await request('/admin/students')).status).toBe(401);
    expect((await request('/admin/students', account.idToken)).status).toBe(403);
    const search = encodeURIComponent('éLA');
    const directory = await request(`/admin/students?search=${search}&status=active&routeId=${routeId}&pageSize=1`, adminToken);
    expect(directory).toMatchObject({ status: 200, body: { data: { total: 1, registeredCount: existingStudents.size + 1, items: [
      expect.objectContaining({ id: account.localId, name, studentId: roll, preferredStopName: 'Synthetic stop 1',
        routeName: 'Synthetic route', routeCode: 'DEMO-R01', notificationStatus: 'off' }),
    ] } } });
    const firstPage = await request<{ items: Array<{id: string}> }>('/admin/students?pageSize=1', adminToken);
    const secondPage = await request<{ items: Array<{id: string}> }>('/admin/students?pageSize=1&page=2', adminToken);
    expect(firstPage.body.data.items[0].id).not.toBe(secondPage.body.data.items[0].id);
    const url = `${origin}/api/v1/admin/students/export.csv?search=${search}&stopId=${stopIds[0]}`;
    const csv = await fetch(url, { headers: { authorization: `Bearer ${adminToken}` } });
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-disposition')).toMatch(/captain-campus-students-\d{4}-\d{2}-\d{2}\.csv/);
    const body = await csv.text();
    expect(body).toContain('"' + name.replace(/"/g, '""') + '"');
    expect(body).toContain(`"'=${roll.slice(1)}"`);
    expect(body).not.toContain('synthetic-token');
    expect((await fetch(url, { headers: { authorization: `Bearer ${studentToken}` } })).status).toBe(403);
    const audits = await db.collection(COLLECTIONS.AUDIT_LOGS).where('action', '==', 'student_directory.exported').get();
    expect(audits.docs.map((entry) => entry.get('after'))).toEqual([{ format: 'csv', rowCount: 1, filtered: true }]);
    const workbookUrl = url.replace('export.csv', 'export.xlsx');
    expect((await fetch(workbookUrl, { headers: { authorization: `Bearer ${studentToken}` } })).status).toBe(403);
    const xlsx = await fetch(workbookUrl, { headers: { authorization: `Bearer ${adminToken}` } });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers.get('content-disposition')).toMatch(/\.xlsx"/);
    const sheet = readStudentXlsx(await xlsx.arrayBuffer());
    expect(sheet.rows.length).toBe(2);
    expect(sheet.rows[1][0]).toBe(name);
    expect(sheet.rows[1][2]).toBe(roll);
    const exports = await db.collection(COLLECTIONS.AUDIT_LOGS).where('action', '==', 'student_directory.exported').get();
    expect(exports.docs.map((entry) => entry.get('after'))).toContainEqual({ format: 'xlsx', rowCount: 1, filtered: true });
  });

  it('enforces route and stop audiences, denies direct reads and persists inbox read status per UID', async () => {
    const user = db.collection(COLLECTIONS.USERS).doc(studentId);
    await user.update({ preferredRouteId: routeId, preferredStopId: stopIds[0] });
    const results = await Promise.all([
      request<Announcement>('/admin/announcements', adminToken, 'POST', { ...announcement, title: 'General inbox notice' }),
      request<Announcement>('/admin/announcements', adminToken, 'POST', { ...announcement, title: 'Route only', affectedRouteIds: [routeId] }),
      request<Announcement>('/admin/announcements', adminToken, 'POST', { ...announcement, title: 'Stop only', affectedStopIds: [stopIds[0]] }),
    ]);
    expect(results.map((result) => result.status)).toEqual([201, 201, 201]);
    const [general, routeNotice, stopNotice] = results.map((result) => result.body.data.announcementId);
    type Inbox = { unreadCount: number; items: Array<{ id: string; isRead: boolean; stopNames: string[] }> };
    const mine = () => request<Inbox>('/me/notifications', studentToken);
    const other = () => request<Inbox>(`/me/notifications?routeId=${routeId}&userId=${studentId}`, otherToken);
    expect((await mine()).body.data.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: general, isRead: false }),
      expect.objectContaining({ id: routeNotice, isRead: false }),
      expect.objectContaining({ id: stopNotice, stopNames: ['Synthetic stop 1'] }),
    ]));
    const otherItems = (await other()).body.data.items;
    expect(otherItems.map((item) => item.id)).toContain(general);
    expect(otherItems.map((item) => item.id)).not.toContain(routeNotice);
    expect(otherItems.map((item) => item.id)).not.toContain(stopNotice);
    expect((await request(`/me/notifications/${routeNotice}`, otherToken, 'PATCH', { read: true })).status).toBe(404);
    expect((await request('/me/notifications', adminToken)).status).toBe(403);
    const before = (await mine()).body.data.unreadCount;
    expect((await request(`/me/notifications/${general}`, studentToken, 'PATCH', { read: true })).status).toBe(200);
    expect((await mine()).body.data.unreadCount).toBe(before - 1);
    expect((await request('/me/notifications/read-all', studentToken, 'POST')).status).toBe(200);
    expect((await mine()).body.data.unreadCount).toBe(0);
    expect((await other()).body.data.items.find((item) => item.id === general)?.isRead).toBe(false);
    const firestore = `http://${TEST_FIREBASE_HOSTS.FIRESTORE_EMULATOR_HOST}/v1/projects/${TEST_FIREBASE_PROJECT}/databases/(default)/documents`;
    expect((await fetch(`${firestore}/announcements/${routeNotice}`, { headers: { authorization: `Bearer ${otherToken}` } })).status).toBe(403);
    expect((await fetch(`${firestore}/announcements/${general}`, { headers: { authorization: `Bearer ${adminToken}` } })).status).toBe(200);
    const snapshots = await db.collection(COLLECTIONS.NOTIFICATIONS).where('data.announcementId', '==', routeNotice).get();
    expect(snapshots.size).toBeGreaterThan(0);
    expect((await fetch(`${firestore}/notifications/${snapshots.docs[0].id}`, { headers: { authorization: `Bearer ${studentToken}` } })).status).toBe(403);
    expect((await fetch(`${firestore}/users/${otherId}?updateMask.fieldPaths=preferredRouteId`, {
      method: 'PATCH', headers: { authorization: `Bearer ${otherToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fields: { preferredRouteId: { stringValue: routeId } } }),
    })).status).toBe(403);
    await user.update({ preferredRouteId: null, preferredStopId: null });
    try {
      expect((await mine()).body.data.items.map((item) => item.id)).not.toContain(routeNotice);
    } finally {
      await user.update({ preferredRouteId: routeId, preferredStopId: stopIds[1] });
    }
  });

  it('keeps notification consent and installation ownership scoped across multiple devices and accounts', async () => {
    const id = randomUUID();
    const secondDevice = randomUUID();
    const token = `synthetic-first-${fixture}`;
    const replacement = `synthetic-rotation-${fixture}`;
    const preferences = '/me/notification-preferences';
    const device = (id: string) => `/me/notification-devices/${id}`;
    expect((await request(preferences, studentToken, 'PATCH', { pushConsent: false, announcements: false })).status).toBe(200);
    expect((await request(device(id), studentToken, 'POST', { token })).status).toBe(409);
    expect((await request(preferences, otherToken)).body.data).toMatchObject({ pushConsent: true, announcements: true });
    expect((await request(preferences, studentToken, 'PATCH', { pushConsent: true, announcements: false })).status).toBe(200);
    expect((await request(preferences, studentToken)).body.data).toMatchObject({ pushConsent: true, announcements: false });
    expect((await request(preferences, studentToken, 'PATCH', { approachingMinutes: 5 })).status).toBe(400);
    expect((await request(device(id), studentToken, 'POST', { token })).status).toBe(200);
    expect((await request(device(id), studentToken, 'POST', { token: replacement })).status).toBe(200);
    expect((await request(device(id), studentToken, 'POST', { token: replacement })).status).toBe(200);
    expect((await request(device(secondDevice), studentToken, 'POST', { token })).status).toBe(200);
    expect((await request(device(randomUUID()), otherToken, 'POST', { token: replacement })).status).toBe(409);
    expect((await request(device(id), otherToken, 'POST', { token: replacement })).status).toBe(409);
    expect((await request(device(id), otherToken, 'DELETE')).status).toBe(200);
    const registrations = db.collection(installationCollection);
    expect((await registrations.doc(id).get()).get('userId')).toBe(studentId);
    const push = jest.mocked(messaging.sendEachForMulticast);
    push.mockClear();
    await createAccount('consent-recipient', 'student', routeId, stopIds[2]);
    const mutedNotice = await request<Announcement>('/admin/announcements', adminToken, 'POST', {
      ...announcement, affectedRouteIds: [routeId],
    });
    expect(mutedNotice.status).toBe(201);
    expect(push.mock.calls[0][0].tokens.length).toBe(1);
    const inbox = await request<{ items: Array<{ id: string }> }>('/me/notifications', studentToken);
    expect(inbox.body.data.items.map((item) => item.id)).toContain(mutedNotice.body.data.announcementId);
    expect((await request(device(id), studentToken, 'DELETE')).status).toBe(200);
    expect((await registrations.doc(id).get()).exists).toBe(false);
    expect((await registrations.doc(secondDevice).get()).get('userId')).toBe(studentId);
    expect((await request(device(id), otherToken, 'POST', { token: replacement })).status).toBe(200);
    expect((await registrations.doc(id).get()).get('userId')).toBe(otherId);
    await request(device(id), otherToken, 'DELETE');
    await request(device(secondDevice), studentToken, 'DELETE');
    await request(preferences, studentToken, 'PATCH', { announcements: true });
  });

  it('publishes once per request key, retries only rejected recipients and prunes invalid devices', async () => {
    const { localId: recipient } = await createAccount('delivery-recipient', 'student', routeId, stopIds[1]);
    const targeted = { ...announcement, affectedRouteIds: [routeId], affectedStopIds: [stopIds[1]] };
    const invalid = randomUUID();
    const invalidToken = `synthetic-invalid-${fixture}`;
    await registerNotificationDevice(recipient, invalid, invalidToken);
    const provider = jest.mocked(messaging.sendEachForMulticast);
    provider.mockClear();
    provider.mockImplementationOnce(async ({ tokens }) => ({
      successCount: 1, failureCount: 2, responses: tokens.map((token) => {
        if (token === invalidToken) {
          return { success: false, error: { code: 'messaging/registration-token-not-registered' } as never };
        }
        if (token === `synthetic-token-student-${fixture}`) {
          return { success: false, error: { code: 'messaging/server-unavailable' } as never };
        }
        return { success: true };
      }),
    }));
    const headers = { 'Idempotency-Key': randomUUID() };
    const submissions = await Promise.all([
      request<Announcement>('/admin/announcements', adminToken, 'POST', targeted, headers),
      request<Announcement>('/admin/announcements', adminToken, 'POST', targeted, headers),
    ]);
    expect(submissions.map((result) => result.status).sort()).toEqual([200, 201]);
    const first = submissions.find((result) => result.status === 201)!;
    expect(first).toMatchObject({ status: 201, body: { data: { status: 'published', deliveryStatus: 'partial', retryableCount: 1 } } });
    const id = first.body.data.announcementId;
    expect(await request('/admin/announcements', adminToken, 'POST', targeted, headers)).toMatchObject({
      status: 200, body: { data: { announcementId: id } },
    });
    expect((await request('/admin/announcements', adminToken, 'POST', { ...targeted, title: 'Different announcement' }, headers)).status).toBe(409);
    expect((await request('/admin/announcements', adminToken, 'POST', { ...announcement, affectedBusIds: [busId] })).status).toBe(400);
    expect(provider).toHaveBeenCalledTimes(1);
    expect((await db.collection(installationCollection).doc(invalid).get()).exists).toBe(false);
    const retryPath = `/admin/announcements/${id}/retry-delivery`;
    expect((await request(retryPath, studentToken, 'POST')).status).toBe(403);
    expect(await request(retryPath, adminToken, 'POST')).toMatchObject({ status: 200, body: {
      data: { deliveryStatus: 'partial', retryableCount: 0, fcmSent: true },
    } });
    expect(provider).toHaveBeenCalledTimes(2);
    expect(provider.mock.calls[1][0].tokens.length).toBe(1);
    expect(provider.mock.calls[1][0].notification?.body).not.toContain(announcement.message);
    expect((await request(retryPath, adminToken, 'POST')).status).toBe(409);
    const notifications = await db.collection(COLLECTIONS.NOTIFICATIONS).where('data.announcementId', '==', id).get();
    expect(new Set(notifications.docs.map((doc) => doc.get('userId'))).size).toBe(notifications.size);
  });

  it('makes the Flutter Firebase profile creation path visible to the authorized directory', async () => {
    const account = await createAccount('mobile-registration', 'student', undefined, undefined, false);
    const users = `http://${TEST_FIREBASE_HOSTS.FIRESTORE_EMULATOR_HOST}/v1/projects/${TEST_FIREBASE_PROJECT}/databases/(default)/documents/users`;
    const name = `Synthetic mobile sign-up ${fixture}`;
    const fields = {
      userId: { stringValue: account.localId }, email: { stringValue: `mobile-registration-${fixture}@example.test` },
      name: { stringValue: name }, studentId: { nullValue: null }, preferredStopId: { nullValue: null },
      profilePhotoUrl: { nullValue: null }, role: { stringValue: 'student' }, status: { stringValue: 'active' },
      createdAt: { stringValue: new Date().toISOString() }, updatedAt: { stringValue: new Date().toISOString() },
    };
    const created = await fetch(`${users}/${account.localId}`, {
      method: 'PATCH', headers: { authorization: `Bearer ${account.idToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fields }),
    });
    expect(created.status).toBe(200);
    expect(await request(`/admin/students?search=${encodeURIComponent(name)}`, adminToken)).toMatchObject({
      status: 200, body: { data: { total: 1, items: [expect.objectContaining({ name, notificationStatus: 'off', status: 'active' })] } },
    });
  });

  it('filters operational trips by Kolkata date and exports the displayed snapshot', async () => {
    const reportPath = '/admin/reports?period=today';
    expect((await request(reportPath, studentToken)).status).toBe(403);
    expect((await request('/admin/reports?period=all', adminToken)).status).toBe(400);
    expect((await request('/admin/reports?period=today&start=1900-01-01', adminToken)).status).toBe(400);
    const { body: { data: before } } = await request<OperationalReport>(reportPath, adminToken);
    const window = reportingWindow('today');
    const labelId = `report-route-${fixture}`;
    const routeName = 'Éla, "Campus"\nLoop';
    await db.collection(COLLECTIONS.ROUTES).doc(labelId).set({ routeId: labelId, routeCode: '=1+1', routeName, status: 'active' });
    const trips = db.collection(COLLECTIONS.TRIPS);
    const included = `report-trip-start-${fixture}`;
    await Promise.all([
      [included, window.startMs, 'completed'],
      [`report-trip-end-${fixture}`, window.endMs, 'cancelled'],
      [`report-trip-legacy-${fixture}`, window.startMs + 2000, 'scheduled'],
      [`report-trip-prev-${fixture}`, window.startMs - 1000, 'cancelled'],
    ].map(([id, timestamp, status]) => trips.doc(String(id)).set({
      tripId: id, routeId: labelId, busId, status,
      scheduledStart: String(id).includes('legacy') ? `${window.period.startDate}T00:00:02+05:30` : new Date(Number(timestamp)).toISOString(),
    })));
    const { body: { data } } = await request<OperationalReport>(reportPath, adminToken);
    expect(data.period).toEqual(window.period);
    expect(data.trips).toMatchObject({
      scheduled: before.trips.scheduled + 1, completed: before.trips.completed + 1, cancelled: before.trips.cancelled,
    });
    expect(data.byRoute).toEqual(expect.arrayContaining([
      expect.objectContaining({ routeLabel: `=1+1 · ${routeName}`, total: 2, completed: 1 }),
    ]));
    expect(data.fleet.registeredRoutes).toBe(before.fleet.registeredRoutes + 1);
    const last7 = (await request<OperationalReport>('/admin/reports?period=last7', adminToken)).body.data;
    expect(last7.byDate).toHaveLength(7);
    expect(last7.trips.cancelled).toBeGreaterThan(data.trips.cancelled);
    const filtered = (await request<{ items: Trip[]; total: number; hasMore: boolean }>(
      `/admin/trips?search=campus%22&date=${window.period.startDate}&pageSize=1`, adminToken)).body.data;
    expect(filtered).toMatchObject({ total: 2, hasMore: true, items: [expect.objectContaining({ routeId: labelId })] });
    const dashboard = (await request<{ fleet: OperationalReport['fleet']; weeklyTrips: OperationalReport['byDate'] }>('/admin/dashboard', adminToken)).body.data;
    expect(dashboard.fleet).toEqual(last7.fleet);
    expect(dashboard.weeklyTrips).toEqual(last7.byDate);
    await trips.doc(included).update({ status: 'cancelled' });
    const url = `${origin}/api/v1/admin/reports/export.csv?period=today&snapshotId=${data.snapshotId}`;
    expect((await fetch(url, { headers: { authorization: `Bearer ${studentToken}` } })).status).toBe(403);
    const csv = await fetch(url, { headers: { authorization: `Bearer ${adminToken}` } });
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-disposition')).toMatch(/captain-campus-operations-today-\d{4}-\d{2}-\d{2}\.csv/);
    const csvText = await csv.text();
    expect(csvText).toContain(`"Completed","${data.trips.completed}","trips"`);
    expect(csvText).toContain(`"'=1+1 · ${routeName.replace(/"/g, '""')}"`);
    expect(csvText).toContain('"On-time performance","Not measured","%"');
    const audit = await db.collection(COLLECTIONS.AUDIT_LOGS).where('action', '==', 'operations_report.exported').get();
    expect(audit.docs.map((record) => record.get('after'))).toEqual([{
      format: 'csv', preset: 'today', startDate: window.period.startDate, endDate: window.period.endDate,
    }]);
    const pdfUrl = url.replace('export.csv', 'export.pdf');
    expect((await fetch(pdfUrl, { headers: { authorization: `Bearer ${studentToken}` } })).status).toBe(403);
    expect((await fetch(pdfUrl.replace('period=today', 'period=month'), { headers: { authorization: `Bearer ${adminToken}` } })).status).toBe(409);
    const pdf = await fetch(pdfUrl, { headers: { authorization: `Bearer ${adminToken}` } });
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-disposition')).toMatch(/\.pdf"/);
    expect(Buffer.from(await pdf.arrayBuffer()).equals(await operationalPdf(data))).toBe(true);
    const exports = await db.collection(COLLECTIONS.AUDIT_LOGS).where('action', '==', 'operations_report.exported').get();
    expect(exports.docs.map((entry) => entry.get('after'))).toContainEqual({
      format: 'pdf', preset: 'today', startDate: window.period.startDate, endDate: window.period.endDate,
    });
  });

  it('uses saved thresholds in student settings, Missed Bus, and the authoritative fleet feed', async () => {
    const route = `settings-route-${fixture}`;
    const alternative = `settings-alternate-${fixture}`;
    const pickup = `settings-pickup-${fixture}`;
    const fleet = ['fresh', 'stale', 'unavailable'].map((state) => `settings-${state}-${fixture}`);
    const now = Date.now();
    const batch = db.batch();
    batch.set(db.collection(COLLECTIONS.STOPS).doc(pickup), {
      stopId: pickup, name: 'Synthetic walking boundary', latitude: 10.0081, longitude: 78, status: 'active',
    });
    batch.set(db.collection(COLLECTIONS.ROUTES).doc(route), {
      routeId: route, routeCode: 'SETTINGS-1', routeName: 'Settings test line', status: 'active', estimatedDuration: 15,
      stopSequence: [stops[0], { ...stops[1], scheduledOffset: 7 }, { ...stops[3], sequence: 3, isPickup: false }],
    });
    batch.set(db.collection(COLLECTIONS.ROUTES).doc(alternative), {
      routeId: alternative, routeCode: 'SETTINGS-2', routeName: 'Settings alternate line', status: 'active',
      stopSequence: [{ ...stops[0], stopId: pickup }, { ...stops[3], sequence: 2, isPickup: false }],
    });
    fleet.forEach((id, index) => {
      batch.set(db.collection(COLLECTIONS.BUSES).doc(id), { busId: id, busNumber: `Synthetic bus ${index + 1}`, status: 'active' });
      batch.set(db.collection(COLLECTIONS.TRIPS).doc(id), {
        tripId: id, busId: id, routeId: route, status: 'in_progress',
        scheduledStart: new Date(now - 600_000).toISOString(),
      });
    });
    await batch.commit();
    await Promise.all(fleet.slice(0, 2).map((id, index) => rtdb.ref(RTDB_PATHS.BUS_LOCATION(id)).set({
      busId: id, tripId: id, latitude: 10, longitude: 78, timestamp: now - (index ? 210_000 : 45_000), source: 'esp32',
    })));
    const settings = '/admin/settings';
    const save = (body: Partial<TransitSettings>) => request<TransitSettings>(settings, adminToken, 'PATCH', body);
    expect((await request(settings, studentToken, 'PATCH', { maxWalkingDistanceMeters: 1000 })).status).toBe(403);
    expect((await save({ staleGpsThresholdSeconds: 0 })).status).toBe(400);
    expect((await save({ maxWalkingDistanceMeters: 800, maxWaitingMinutes: 15, staleGpsThresholdSeconds: 180 })).status).toBe(200);
    const getAdvice = () => request<{ recommendations: Array<{ busId: string }>; nearbyStops: Array<{ stopId: string }> }>(
      '/missed-bus', studentToken, 'POST', { preferredStopId: stopIds[1], studentLatitude: 10, studentLongitude: 78 });
    const initial = (await getAdvice()).body.data;
    expect(initial.nearbyStops.map((item) => item.stopId)).not.toContain(pickup);
    expect(initial.recommendations.map((item) => item.busId)).toContain(fleet[0]);
    const telemetry = () => request<Record<string, { isStale: boolean }>>('/transit/locations', studentToken);
    const initialLocations = (await telemetry()).body.data;
    expect(initialLocations[fleet[0]].isStale).toBe(false);
    expect(initialLocations[fleet[1]].isStale).toBe(true);
    expect(initialLocations[fleet[2]]).toBeUndefined();
    const report = (await request<OperationalReport>('/admin/reports', adminToken)).body.data;
    expect(report.fleet.telemetry).toMatchObject({
      fresh: expect.any(Number), stale: expect.any(Number), unavailable: expect.any(Number),
    });
    expect(report.fleet.telemetry!.fresh).toBeGreaterThanOrEqual(1);
    expect(report.fleet.telemetry!.stale).toBeGreaterThanOrEqual(1);
    expect(report.fleet.telemetry!.unavailable).toBeGreaterThanOrEqual(1);
    expect(await save({ maxWalkingDistanceMeters: 1000, maxWaitingMinutes: 6 })).toMatchObject({
      status: 200, body: { data: { maxWalkingDistanceMeters: 1000, maxWaitingMinutes: 6, staleGpsThresholdSeconds: 180,
        arrivalAlertMinutes: 5, simulationEnabled: true } },
    });
    expect((await db.collection('settings').doc('transit').get()).get('maxWalkingDistanceMeters')).toBe(1000);
    expect((await request<TransitSettings>(settings, adminToken)).body.data.maxWalkingDistanceMeters).toBe(1000);
    expect((await request<TransitSettings>('/settings/public', studentToken)).body.data).toMatchObject({
      maxWalkingDistanceMeters: 1000, maxWaitingMinutes: 6,
    });
    const updated = (await getAdvice()).body.data;
    expect(updated.nearbyStops.map((item) => item.stopId)).toContain(pickup);
    expect(updated.recommendations.map((item) => item.busId)).not.toContain(fleet[0]);
    expect((await save({ staleGpsThresholdSeconds: 20 })).status).toBe(200);
    expect((await telemetry()).body.data[fleet[0]].isStale).toBe(true);
    expect((await request(`/buses/${fleet[0]}/location`, studentToken)).body.data).toMatchObject({ isStale: true });
  });

  it('validates canonical campus changes and exposes only configured public support details', async () => {
    const id = stopIds[0];
    expect(await request('/admin/settings', adminToken, 'PATCH', { campus: { stopId: id } })).toMatchObject({
      status: 409, body: { error: { code: 'CAMPUS_CONFIRMATION_REQUIRED' } },
    });
    expect((await request('/admin/settings', adminToken, 'PATCH', {
      campus: { stopId: 'missing-stop' }, confirmCampusChange: true,
    })).status).toBe(400);
    expect(await request('/admin/settings', adminToken, 'PATCH', {
      campus: { stopId: id, name: 'Untrusted name', latitude: 50, longitude: 50 }, confirmCampusChange: true,
      expectedCampusStopId: stopIds[3],
    })).toMatchObject({
      status: 200, body: { data: { campus: { stopId: id, name: 'Synthetic stop 1', latitude: 10, longitude: 78 } } },
    });
    expect((await request('/admin/stops/' + id, adminToken, 'DELETE')).status).toBe(409);
    expect((await request('/boarding-stops', studentToken)).body.data).not.toContain(id);
    expect((await request('/routes/' + routeId, studentToken)).body.data).toMatchObject({ routeId, destinationStopId: stopIds[3] });
    expect((await request('/settings/public', studentToken)).body.data).toMatchObject({ campus: { stopId: id, latitude: 10 } });
    expect((await request('/settings/support')).body.data).toEqual({ privacyUrl: null, email: null, phone: null });
    expect((await request('/admin/settings', adminToken, 'PATCH', {
      support: { privacyUrl: 'https://example.test/student-policy', email: 'synthetic@example.test', phone: '+91 1234567890' },
    })).status).toBe(200);
    expect((await request('/settings/support')).body.data).toEqual({
      privacyUrl: 'https://example.test/student-policy', email: 'synthetic@example.test', phone: '+91 1234567890',
    });
    const archived = `inactive-route-${fixture}`;
    await db.collection(COLLECTIONS.ROUTES).doc(archived).set({ routeId: archived, routeName: 'Synthetic archived line', status: 'inactive' });
    expect((await request('/admin/routes', studentToken)).status).toBe(403);
    expect((await request<RouteSummary[]>('/admin/routes', adminToken)).body.data.map((route) => route.routeId)).toContain(archived);
    expect((await request<RouteSummary[]>('/routes', studentToken)).body.data.map((route) => route.routeId)).not.toContain(archived);
  });
});
