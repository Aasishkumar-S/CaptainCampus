import type * as FirebaseFirestore from 'firebase-admin/firestore';
import type { DataSnapshot } from 'firebase-admin/database';
import { COLLECTIONS, LiveLocation, LiveLocationWithStatus, RTDB_PATHS, TransitSettings, GPS_STALE_THRESHOLD_MS } from '@captain-campus/shared_types';
import { db, rtdb } from '../config/firebase';
import { simulationEnvironment } from '../config/testFirebase';
import { mergeMobileLocations, startMobileProjectionFeed } from '../services/driverTracking';
import { getTransitSettings } from '../routes/settings';

export async function allowedSimulation(settings?: TransitSettings): Promise<boolean> {
  return simulationEnvironment() && (settings ?? await getTransitSettings()).simulationEnabled;
}

export function projectTransitLocations(
  trips: Array<{ id: string; busId: string; routeId: string }>,
  buses: ReadonlySet<string>,
  locations: Record<string, LiveLocation>,
  now: number,
  staleSeconds: number,
  simulation: boolean,
): Record<string, LiveLocationWithStatus> {
  return Object.fromEntries(trips.flatMap(({ id, busId, routeId }) => {
    const location = locations[busId];
    if (!buses.has(busId) || !validLocation(location, now) ||
        location.tripId !== id || (location.source === 'simulator' && !simulation)) return [];
    const { latitude, longitude, speed, heading, accuracy, source, timestamp } = location;
    return [[busId, {
      busId, tripId: id, latitude, longitude, speed, heading, accuracy, source, timestamp,
      routeId, isStale: now - timestamp > staleSeconds * 1000,
    }]];
  }));
}

// One set of shared server-side subscriptions per backend process, independent of viewer count.
let cachedTrips: FirebaseFirestore.QueryDocumentSnapshot[] | undefined;
let cachedBuses: FirebaseFirestore.QueryDocumentSnapshot[] | undefined;
let cachedSettings: { staleGpsThresholdSeconds: number; simulationEnabled: boolean; campusStopId?: string } | undefined;
let cachedHardware: Record<string, LiveLocation> | undefined;
export function startTransitLocationFeed() {
  const active = db.collection(COLLECTIONS.TRIPS).where('status', '==', 'in_progress');
  const stops = [
    // Cloud Firestore does not support field masks on real-time query listeners.
    active.onSnapshot(snapshot => { cachedTrips = snapshot.docs; }, () => { cachedTrips = undefined; }),
    db.collection(COLLECTIONS.BUSES).where('status', 'in', ['active', 'delayed']).onSnapshot(snapshot => { cachedBuses = snapshot.docs; }, () => { cachedBuses = undefined; }),
    db.collection('settings').doc('transit').onSnapshot(snapshot => {
      const raw = snapshot.get('staleGpsThresholdSeconds');
      cachedSettings = { staleGpsThresholdSeconds: Number.isInteger(raw) && raw >= 1 && raw <= 3600 ? raw : GPS_STALE_THRESHOLD_MS / 1000,
        simulationEnabled: snapshot.get('simulationEnabled') === true, campusStopId: snapshot.get('campus.stopId') };
    }, () => { cachedSettings = undefined; }),
    startMobileProjectionFeed(),
  ];
  const hardware = rtdb.ref(RTDB_PATHS.LIVE_LOCATIONS);
  const connection = rtdb.ref('.info/connected');
  const received = (snapshot: DataSnapshot) => { cachedHardware = snapshot.val() ?? {}; };
  const clear = () => { cachedHardware = undefined; };
  const connected = (snapshot: DataSnapshot) => { if (!snapshot.val()) clear(); };
  hardware.on('value', received, clear); connection.on('value', connected, clear);
  return () => { for (const stop of stops) stop(); hardware.off('value', received); connection.off('value', connected);
    cachedTrips = cachedBuses = undefined; cachedSettings = cachedHardware = undefined; };
}

const locationReads = { cached: 0, fallback: 0 };
export function transitLocationMetrics() { return { ...locationReads }; }

// Alert evaluation shares the accepted-location feed; never falls back to a database scan.
export async function cachedArrivalSnapshot() {
  if (!cachedTrips || !cachedBuses || !cachedSettings || !cachedHardware) return undefined;
  const trips = cachedTrips;
  const buses = cachedBuses;
  const settings = cachedSettings;
  return { trips, buses, settings, locations: await mergeMobileLocations(cachedHardware, buses, Date.now(), true) };
}

export async function getTransitLocations(busId?: string): Promise<Record<string, LiveLocationWithStatus>> {
  if (cachedTrips && cachedBuses && cachedSettings && cachedHardware) {
    locationReads.cached++;
    const trips = cachedTrips.filter(doc => !busId || doc.get('busId') === busId);
    const ids = new Set(trips.map(doc => doc.get('busId') as string));
    const buses = cachedBuses.filter(doc => ids.has(doc.id));
    return projectTransitLocations(trips.map(doc => ({ id: doc.id, busId: doc.get('busId'), routeId: doc.get('routeId') })),
      new Set(buses.map(doc => doc.id)), await mergeMobileLocations(cachedHardware, buses), Date.now(), cachedSettings.staleGpsThresholdSeconds,
      simulationEnvironment() && cachedSettings.simulationEnabled);
  }
  locationReads.fallback++;
  const active = db.collection(COLLECTIONS.TRIPS).where('status', '==', 'in_progress');
  const [snapshot, trips, settings] = await Promise.all([
    rtdb.ref(busId ? RTDB_PATHS.BUS_LOCATION(busId) : RTDB_PATHS.LIVE_LOCATIONS).once('value'),
    (busId ? active.where('busId', '==', busId) : active).select('busId', 'routeId').get(),
    getTransitSettings(),
  ]);
  const ids = [...new Set(trips.docs.map((doc) => doc.get('busId') as string).filter(Boolean))];
  const registered = ids.length ? await db.getAll(...ids.map((id) => db.collection(COLLECTIONS.BUSES).doc(id))) : [];
  const buses = new Set(registered.filter((doc) => doc.exists && ['active', 'delayed'].includes(doc.get('status'))).map((doc) => doc.id));
  const locations = (busId ? { [busId]: snapshot.val() } : snapshot.val() ?? {}) as Record<string, LiveLocation>;
  return projectTransitLocations(
    trips.docs.map((doc) => ({ id: doc.id, busId: doc.get('busId') as string, routeId: doc.get('routeId') as string })),
    buses, await mergeMobileLocations(locations, registered), Date.now(), settings.staleGpsThresholdSeconds, await allowedSimulation(settings),
  );
}

export function validLocation(value: LiveLocation | undefined, now: number): value is LiveLocation {
  return !!value && Number.isFinite(value.latitude) && Math.abs(value.latitude) <= 90 &&
    Number.isFinite(value.longitude) && Math.abs(value.longitude) <= 180 &&
    Number.isFinite(value.timestamp) && value.timestamp > 0 && value.timestamp <= now + 60_000;
}
