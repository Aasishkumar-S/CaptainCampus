import { reservePilotPush } from './pilotPush';
import type * as FirebaseFirestore from 'firebase-admin/firestore';
import { FieldPath } from 'firebase-admin/firestore';
import { createHash, randomUUID } from 'node:crypto';
import { COLLECTIONS, LiveLocation, Route, Stop, User, RTDB_PATHS } from '@captain-campus/shared_types';
import { auth, db, messaging, rtdb } from '../config/firebase';
import { cachedArrivalSnapshot } from '../utils/transitLocations';
import { activeStudent } from '../utils/announcementAudience';
import { getMobileState } from './driverTracking';
import { arrivalGeometry, ArrivalGeometry, approachingStops } from './arrivalProgress';
import { installationCollection, removeNotificationDevice, tokenCollection, tokenKey } from './notificationDevices';
import { invalidTokenCodes, pushAllowed, retryableCodes } from './notificationService';

const pageSize = 20;
const maxPages = 2;
const maxDevices = 4;
const maxTripsPerTick = 100;
const retryDelayMs = 60_000;
const deliveryLifetimeMs = 120_000;
const windows = () => db.collection('arrivalAlertWindows');
const deliveries = () => db.collection('arrivalAlertDeliveries');
const users = () => db.collection(COLLECTIONS.USERS);
const notices = () => db.collection(COLLECTIONS.NOTIFICATIONS);
const id = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const arrivalNotificationId = (uid: string, tripId: string, stopId: string) => id('arrival', uid, tripId, stopId);
export const arrivalWindowId = (tripId: string, stopId: string) => id('arrival-window', tripId, stopId);

export interface ArrivalCandidate {
  tripId: string; busId: string; routeId: string; stopId: string; busNumber: string;
  driverId?: string; trackingSource?: string; geometry: ArrivalGeometry; campusId: string;
  staleSeconds: number; previous: LiveLocation; latest: LiveLocation; etaSeconds: number;
}
type Delivery = { windowId: string; userId: string; tripId: string; stopId: string; busId: string; routeId: string;
  state: 'pending' | 'sending' | 'retryable' | 'done' | 'expired' | 'uncertain'; attempt: number; expiresAt: number;
  nextAttemptAt: number; retryKeys?: string[]; claim?: string };
type Device = { key: string; token: string; installationId: string; userId: string; noticeId: string };
const eligible = (profile: User | undefined, candidate: ArrivalCandidate) => activeStudent(profile) &&
  profile.preferredRouteId === candidate.routeId && profile.preferredStopId === candidate.stopId && pushAllowed(profile, 'bus_approaching');

// Logical document reads/writes including transaction callbacks and empty-query minimums.
const metrics = { reads: 0, writes: 0, rtdbReads: 0, evaluations: 0, messages: 0, authChecks: 0 };
export function arrivalMetrics() { return { ...metrics }; }
async function readAll(tx: FirebaseFirestore.Transaction, refs: FirebaseFirestore.DocumentReference[]) {
  metrics.reads += refs.length;
  return refs.length ? tx.getAll(...refs) : [];
}
async function query(tx: FirebaseFirestore.Transaction, ref: FirebaseFirestore.Query) {
  const result = await tx.get(ref); metrics.reads += Math.max(1, result.size); return result;
}

// Called only for a candidate alert page/dispatch, never from the telemetry transaction.
async function currentSample(candidate: ArrivalCandidate, now: number) {
  metrics.rtdbReads++;
  let latest: LiveLocation | undefined;
  if (candidate.trackingSource === 'mobile_gps') {
    if (!candidate.driverId) return;
    const mobile = await getMobileState(candidate.driverId);
    if (mobile?.session?.uid !== candidate.driverId || mobile.session.busId !== candidate.busId ||
        mobile.session.tripId !== candidate.tripId || mobile.session.expiresAt <= now || candidate.previous.timestamp < mobile.session.startedAt) return;
    latest = mobile.location;
  } else {
    latest = (await rtdb.ref(RTDB_PATHS.BUS_LOCATION(candidate.busId)).once('value')).val() ?? undefined;
    if (candidate.trackingSource === 'unconfigured' || latest?.source === 'phone_gps' || latest?.deviceId !== candidate.latest.deviceId) return;
  }
  if (!latest || latest.tripId !== candidate.tripId || latest.busId !== candidate.busId || latest.timestamp < candidate.latest.timestamp) return;
  const previous = latest.timestamp - candidate.latest.timestamp < 4000 ? candidate.previous : candidate.latest;
  const stop = approachingStops(candidate.geometry, previous, latest, candidate.campusId, now, candidate.staleSeconds)
    .find(x => x.stop.stopId === candidate.stopId);
  return stop ? { latest, etaSeconds: stop.etaSeconds } : undefined;
}

// Shared topology validation once per transaction/page, with consent and inbox writes in the same transaction.
async function contextValid(tx: FirebaseFirestore.Transaction, c: ArrivalCandidate) {
  const [trip, bus, route, settings] = await readAll(tx, [db.collection(COLLECTIONS.TRIPS).doc(c.tripId),
    db.collection(COLLECTIONS.BUSES).doc(c.busId), db.collection(COLLECTIONS.ROUTES).doc(c.routeId), db.collection('settings').doc('transit')]);
  if (trip.get('status') !== 'in_progress' || trip.get('busId') !== c.busId || trip.get('routeId') !== c.routeId ||
      (bus.get('currentTripId') && bus.get('currentTripId') !== c.tripId) || !['active', 'delayed'].includes(bus.get('status')) ||
      bus.get('trackingSource') !== c.trackingSource || bus.get('driverId') !== c.driverId ||
      (bus.get('currentRouteId') && bus.get('currentRouteId') !== c.routeId) || settings.get('campus.stopId') !== c.campusId ||
      (Number.isInteger(settings.get('staleGpsThresholdSeconds')) && settings.get('staleGpsThresholdSeconds') < c.staleSeconds)) return false;
  if (c.trackingSource === 'mobile_gps' && (bus.get('currentTripId') !== c.tripId || trip.get('driverId') !== c.driverId)) return false;
  const active = await query(tx, db.collection(COLLECTIONS.TRIPS).where('busId', '==', c.busId).where('status', '==', 'in_progress').limit(2));
  if (active.size !== 1 || active.docs[0].id !== c.tripId) return false;
  if (c.trackingSource !== 'mobile_gps') {
    const deviceId = bus.get('gpsDeviceId');
    if (!deviceId || c.latest.deviceId !== deviceId) return false;
    const [device] = await readAll(tx, [db.collection(COLLECTIONS.GPS_DEVICES).doc(deviceId)]);
    if (device.get('status') !== 'active' || device.get('assignedBusId') !== c.busId ||
        (c.trackingSource === 'esp32' && device.get('deviceType') !== 'esp32') || device.get('deviceType') === 'simulator') return false;
  }
  const routeData = route.data() as Route | undefined;
  if (!routeData || !Array.isArray(routeData.stopSequence) || routeData.stopSequence.length > 60) return false;
  const stopIds = [...new Set(routeData.stopSequence.map(s => s.stopId))];
  const stopDocs = await readAll(tx, stopIds.map(stopId => db.collection(COLLECTIONS.STOPS).doc(stopId)));
  const geometry = arrivalGeometry(routeData, new Map(stopDocs.filter(s => s.exists).map(s => [s.id, { ...s.data(), stopId: s.id } as Stop])));
  return geometry?.signature === c.geometry.signature;
}

export class ArrivalAlertProcessor {
  private finished = new Map<string, string>();
  isFinished(candidate: ArrivalCandidate) { return this.finished.has(arrivalWindowId(candidate.tripId, candidate.stopId)); }

  async page(candidate: ArrivalCandidate, now = Date.now()) {
    const windowId = arrivalWindowId(candidate.tripId, candidate.stopId);
    if (this.finished.has(windowId)) return;
    const sample = await currentSample(candidate, now);
    if (!sample) return;
    const result = await db.runTransaction(async tx => {
      const window = windows().doc(windowId);
      const [state] = await readAll(tx, [window]);
      if (state.get('finished') === true) return true;
      if (!await contextValid(tx, candidate)) return false;
      let audience = users().where('role', '==', 'student').where('preferredRouteId', '==', candidate.routeId)
        .where('preferredStopId', '==', candidate.stopId).where('notificationPreferences.pushConsent', '==', true)
        .orderBy(FieldPath.documentId()).limit(pageSize);
      if (state.get('cursor')) audience = audience.startAfter(state.get('cursor'));
      const students = await query(tx, audience);
      const recipients = students.docs.filter(doc => eligible(doc.data() as User, candidate));
      const refs = recipients.map(doc => notices().doc(arrivalNotificationId(doc.id, candidate.tripId, candidate.stopId)));
      const existing = await readAll(tx, refs);
      // Read the tracker again as close as possible to inbox creation. This is
      // a read-only cross-store check; Firestore and RTDB are not atomic.
      const confirmed = recipients.length ? await currentSample(candidate, Date.now()) : sample;
      if (!confirmed) return false;
      const stop = candidate.geometry.points.find(p => p.stop.stopId === candidate.stopId)!.stop;
      for (let i = 0; i < recipients.length; i++) {
        if (existing[i].exists) continue;
        const uid = recipients[i].id, noticeId = refs[i].id;
        const notice = { notificationId: noticeId, userId: uid, type: 'bus_approaching', title: `Bus ${candidate.busNumber} approaching`,
          message: `Your bus is approximately ${Math.ceil(confirmed.etaSeconds / 60)} minutes from ${stop.name}.`,
          relatedBusId: candidate.busId, relatedRouteId: candidate.routeId, relatedStopId: candidate.stopId, relatedTripId: candidate.tripId,
          isRead: false, createdAt: new Date(now).toISOString(), data: { etaMinutes: Math.ceil(confirmed.etaSeconds / 60) } };
        const delivery: Delivery = { windowId, userId: uid, tripId: candidate.tripId, busId: candidate.busId, routeId: candidate.routeId,
          stopId: candidate.stopId, state: 'pending', attempt: 0, nextAttemptAt: now, expiresAt: now + deliveryLifetimeMs };
        tx.create(refs[i], notice); tx.create(deliveries().doc(noticeId), delivery); metrics.writes += 2;
      }
      const finished = students.size < pageSize;
      tx.set(window, { tripId: candidate.tripId, stopId: candidate.stopId, finished,
        cursor: students.docs.at(-1)?.id ?? state.get('cursor') ?? null }); metrics.writes++;
      return finished;
    });
    if (result) this.finished.set(windowId, candidate.tripId);
  }

  // The claim is durable before FCM. A process loss or ambiguous send leaves `sending`, never replayed.
  async dispatch(candidate: ArrivalCandidate, refs: FirebaseFirestore.DocumentReference[], now = Date.now()) {
    if (!refs.length) return;
    const sample = await currentSample(candidate, now);
    if (!sample) return;
    const claim = randomUUID();
    const claimed = await db.runTransaction(async tx => {
      if (!await contextValid(tx, candidate)) return [];
      const pending = await readAll(tx, refs);
      const work = pending.flatMap((doc) => {
        const data = doc.data() as Delivery | undefined;
        return data && data.windowId === arrivalWindowId(candidate.tripId, candidate.stopId) && ['pending', 'retryable'].includes(data.state) &&
          data.attempt < 2 && data.nextAttemptAt <= now && data.expiresAt > now ? [{ ref: doc.ref, data }] : [];
      });
      const profiles = await readAll(tx, work.map(item => users().doc(item.data.userId)));
      const registrations = await Promise.all(work.map((item, index) => eligible(profiles[index].data() as User | undefined, candidate)
        ? query(tx, db.collection(installationCollection).where('userId', '==', item.data.userId).limit(maxDevices)) : undefined));
      const devices = registrations.flatMap((result, index) => (result?.docs ?? []).flatMap(doc => {
        const { userId, key, token } = doc.data(); const item = work[index];
        return typeof token === 'string' && typeof key === 'string' && tokenKey(token) === key && userId === item.data.userId &&
          (item.data.state !== 'retryable' || item.data.retryKeys?.includes(key))
          ? [{ key, token, userId, installationId: doc.id, noticeId: item.ref.id }] : [];
      }));
      const bindings = await readAll(tx, devices.map(device => db.collection(tokenCollection).doc(device.key)));
      const authorized = devices.filter((device, i) => bindings[i].get('userId') === device.userId && bindings[i].get('installationId') === device.installationId);
      for (const item of work) {
        const hasDevices = authorized.some(d => d.noticeId === item.ref.id);
        tx.update(item.ref, { state: hasDevices ? 'sending' : 'done', attempt: item.data.attempt + 1, claim }); metrics.writes++;
      }
      return authorized;
    });
    if (!claimed.length) return;
    // Recheck the authoritative tracker after committing the claim. There is no cross-database atomicity.
    const current = await currentSample(candidate, Date.now());
    if (!current) { await this.finish(claimed, claim, new Map(), Date.now()); return; }
    const userIds = [...new Set(claimed.map(d => d.userId))];
    metrics.authChecks += userIds.length;
    let liveUsers: Set<string>;
    try {
      const response = await auth.getUsers(userIds.map(uid => ({ uid })));
      liveUsers = new Set(response.users.filter(user => !user.disabled).map(user => user.uid));
    } catch { await this.finish(claimed, claim, new Map(), Date.now()); return; }
    const devices = await db.runTransaction(async tx => {
      if (!await contextValid(tx, candidate)) return [];
      const current = claimed.filter(device => liveUsers.has(device.userId));
      const ids = [...new Set(current.map(device => device.userId))];
      const profiles = await readAll(tx, ids.map(uid => users().doc(uid)));
      const allowed = new Set(profiles.filter(doc => eligible(doc.data() as User | undefined, candidate)).map(doc => doc.id));
      const registrations = await readAll(tx, current.map(device => db.collection(installationCollection).doc(device.installationId)));
      const bindings = await readAll(tx, current.map(device => db.collection(tokenCollection).doc(device.key)));
      return current.filter((device, index) => allowed.has(device.userId) && registrations[index].get('userId') === device.userId &&
        registrations[index].get('key') === device.key && registrations[index].get('token') === device.token &&
        bindings[index].get('userId') === device.userId && bindings[index].get('installationId') === device.installationId);
    });
    const outcomes = new Map<string, 'retryable' | 'accepted' | 'invalid' | 'failed' | 'uncertain'>();
    // A confirmation read cannot lock RTDB against subsequent revocation. Keep payload generic and TTL bounded.
    const finalSample = await currentSample(candidate, Date.now());
    if (devices.length && finalSample) {
      try {
        await reservePilotPush(devices);
        metrics.messages += devices.length;
        const response = await messaging.sendEach(devices.map(device => ({ token: device.token,
          notification: { title: 'Captain Campus', body: 'Your bus is approaching. Open the app to view details.' },
          data: { type: 'bus_approaching', notificationId: device.noticeId },
          android: { ttl: Math.max(1, Math.min(60_000, Math.floor(finalSample.etaSeconds * 1000))),
            notification: { channelId: 'captain_campus_notifications', tag: device.noticeId } },
        })));
        for (const [i, device] of devices.entries()) {
          const result = response.responses[i], code = result?.error?.code ?? '';
          if (result?.success) outcomes.set(device.key, 'accepted');
          else if (invalidTokenCodes.has(code)) {
            outcomes.set(device.key, 'invalid');
            await removeNotificationDevice(device.userId, device.installationId, device.key).catch(() => undefined);
          } else if (result && retryableCodes.has(code)) outcomes.set(device.key, 'retryable');
          else outcomes.set(device.key, !result || code === 'messaging/unknown-error' ? 'uncertain' : 'failed');
        }
      } catch { for (const device of devices) outcomes.set(device.key, 'uncertain'); }
    }
    await this.finish(claimed, claim, outcomes, Date.now());
  }

  private async finish(devices: Device[], claim: string, outcomes: ReadonlyMap<string, string>, now: number) {
    const ids = [...new Set(devices.map(d => d.noticeId))];
    await db.runTransaction(async tx => {
      const docs = await readAll(tx, ids.map(noticeId => deliveries().doc(noticeId)));
      for (const doc of docs) {
        const data = doc.data() as Delivery | undefined;
        if (!data || data.claim !== claim || data.state !== 'sending') continue;
        const own = devices.filter(d => d.noticeId === doc.id);
        const retryKeys = own.filter(d => outcomes.get(d.key) === 'retryable').map(d => d.key);
        const nextAttemptAt = now + retryDelayMs + parseInt(doc.id.slice(0, 4), 16) % 5000;
        const retry = retryKeys.length > 0 && data.attempt < 2 && nextAttemptAt < data.expiresAt;
        tx.update(doc.ref, { state: retry ? 'retryable' : own.some(d => outcomes.get(d.key) === 'uncertain') ? 'uncertain' : 'done',
          retryKeys: retry ? retryKeys : [], nextAttemptAt: retry ? nextAttemptAt : now }); metrics.writes++;
      }
    });
  }

  async drain(candidates: ReadonlyMap<string, ArrivalCandidate>, now = Date.now()) {
    if (!candidates.size) return;
    const due = await deliveries().where('state', 'in', ['pending', 'retryable']).where('nextAttemptAt', '<=', now)
      .orderBy('nextAttemptAt').limit(pageSize * maxPages).get();
    metrics.reads += Math.max(1, due.size);
    const groups = new Map<string, FirebaseFirestore.DocumentReference[]>();
    const unavailable = due.docs.filter(doc => !candidates.has(doc.get('windowId')) || doc.get('expiresAt') <= now);
    // Expired or temporarily ineligible work never blocks later due pages.
    if (unavailable.length) await db.runTransaction(async tx => {
      const docs = await readAll(tx, unavailable.map(doc => doc.ref));
      for (const doc of docs) {
        if (!['pending', 'retryable'].includes(doc.get('state')) || doc.get('nextAttemptAt') > now) continue;
        tx.update(doc.ref, doc.get('expiresAt') <= now ? { state: 'expired' } : { nextAttemptAt: now + 30_000 }); metrics.writes++;
      }
    });
    for (const doc of due.docs) {
      const windowId = doc.get('windowId');
      if (!candidates.has(windowId) || doc.get('expiresAt') <= now) continue;
      const group = groups.get(windowId) ?? []; group.push(doc.ref); groups.set(windowId, group);
    }
    for (const [windowId, refs] of groups) await this.dispatch(candidates.get(windowId)!, refs, now);
  }

  forgetInactive(trips: ReadonlySet<string>) {
    for (const [windowId, tripId] of this.finished) if (!trips.has(tripId)) this.finished.delete(windowId);
  }
}

export function startArrivalAlerts(intervalMs = 10_000) {
  const processor = new ArrivalAlertProcessor();
  let routes: Map<string, Route> | undefined, stops: Map<string, Stop> | undefined;
  const unsubscribers = [db.collection(COLLECTIONS.ROUTES).where('status', '==', 'active').onSnapshot(snapshot => {
    routes = new Map(snapshot.docs.map(doc => [doc.id, { ...doc.data(), routeId: doc.id } as Route])); metrics.reads += Math.max(1, snapshot.docChanges().length);
  }, () => { routes = undefined; }), db.collection(COLLECTIONS.STOPS).where('status', 'in', ['active', 'temporary']).onSnapshot(snapshot => {
    stops = new Map(snapshot.docs.map(doc => [doc.id, { ...doc.data(), stopId: doc.id } as Stop])); metrics.reads += Math.max(1, snapshot.docChanges().length);
  }, () => { stops = undefined; })];
  const pairs = new Map<string, { previous?: LiveLocation; latest: LiveLocation; signature: string }>();
  let running = false, stopped = false, cursor = 0, tripCursor = 0, lastDrain = 0;
  const tick = async () => {
    if (running || stopped || !routes || !stops) return;
    running = true;
    try {
      const snapshot = await cachedArrivalSnapshot();
      if (!snapshot?.settings.campusStopId || !stops.has(snapshot.settings.campusStopId)) { pairs.clear(); return; }
      const now = Date.now(), candidates = new Map<string, ArrivalCandidate>(), active = new Set(snapshot.trips.map(doc => doc.id));
      const geometries = new Map<string, ArrivalGeometry | undefined>();
      const tripCount = Math.min(maxTripsPerTick, snapshot.trips.length);
      for (let i = 0; i < tripCount; i++) {
        const trip = snapshot.trips[(tripCursor + i) % snapshot.trips.length];
        const busId = trip.get('busId') as string, routeId = trip.get('routeId') as string;
        const bus = snapshot.buses.find(doc => doc.id === busId), latest = snapshot.locations[busId], route = routes.get(routeId);
        if (!bus || !latest || latest.tripId !== trip.id || !route) { pairs.delete(trip.id); continue; }
        const mobile = bus.get('trackingSource') === 'mobile_gps';
        if ((bus.get('currentTripId') && bus.get('currentTripId') !== trip.id) || (bus.get('currentRouteId') && bus.get('currentRouteId') !== routeId) ||
            (mobile ? bus.get('driverId') !== trip.get('driverId') || bus.get('currentTripId') !== trip.id
              : !bus.get('gpsDeviceId') || latest.deviceId !== bus.get('gpsDeviceId'))) { pairs.delete(trip.id); continue; }
        if (!geometries.has(routeId)) geometries.set(routeId, arrivalGeometry(route, stops));
        const geometry = geometries.get(routeId);
        if (!geometry) continue;
        const saved = pairs.get(trip.id);
        if (saved && latest.timestamp < saved.latest.timestamp) continue;
        const pair = saved?.signature === geometry.signature && latest.timestamp === saved.latest.timestamp ? saved
          : { latest, previous: saved?.signature === geometry.signature ? saved.latest : undefined, signature: geometry.signature };
        pairs.set(trip.id, pair);
        if (!pair.previous) continue;
        metrics.evaluations++;
        for (const result of approachingStops(geometry, pair.previous, latest, snapshot.settings.campusStopId, now, snapshot.settings.staleGpsThresholdSeconds)) {
          const candidate = { tripId: trip.id, busId, routeId, stopId: result.stop.stopId, busNumber: bus.get('busNumber') ?? 'campus shuttle',
            driverId: bus.get('driverId'), trackingSource: bus.get('trackingSource'), geometry, campusId: snapshot.settings.campusStopId,
            staleSeconds: snapshot.settings.staleGpsThresholdSeconds, previous: pair.previous, latest, etaSeconds: result.etaSeconds };
          candidates.set(arrivalWindowId(trip.id, result.stop.stopId), candidate);
        }
      }
      tripCursor = snapshot.trips.length ? (tripCursor + tripCount) % snapshot.trips.length : 0;
      for (const tripId of pairs.keys()) if (!active.has(tripId)) pairs.delete(tripId);
      processor.forgetInactive(active);
      const eligibleWindows = [...candidates.values()].filter(candidate => !processor.isFinished(candidate));
      for (let i = 0; i < Math.min(maxPages, eligibleWindows.length); i++) {
        if (stopped) return;
        await processor.page(eligibleWindows[(cursor + i) % eligibleWindows.length], now);
      }
      cursor = eligibleWindows.length ? (cursor + maxPages) % eligibleWindows.length : 0;
      if (!stopped && candidates.size && now - lastDrain >= 15_000) { lastDrain = now; await processor.drain(candidates, now); }
    } catch { console.warn('Arrival reminder evaluation unavailable; will retry bounded work.'); }
    finally { running = false; }
  };
  const timer = intervalMs > 0 ? setInterval(() => void tick(), intervalMs) : undefined;
  timer?.unref();
  return { tick, ready: () => Boolean(routes && stops), stop: () => { stopped = true; if (timer) clearInterval(timer); unsubscribers.forEach(stop => stop()); } };
}
