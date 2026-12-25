import type * as FirebaseFirestore from 'firebase-admin/firestore';
import { mergeMobileLocations } from './driverTracking';
import { COLLECTIONS, FleetSnapshot, LiveLocation, RTDB_PATHS } from '@captain-campus/shared_types';
import { db, rtdb } from '../config/firebase';
import { getTransitSettings } from '../routes/settings';
import { allowedSimulation, projectTransitLocations } from '../utils/transitLocations';
import { deviceHeartbeat } from '../utils/deviceCredentials';
import { countTelemetry } from '../utils/operationalMetrics';

export async function getFleetSnapshot(now = Date.now()) {
  const collection = (name: string) => db.collection(name);
  const [buses, routes, stops, students, devices, active, scheduled, delayed, settings, gps] = await Promise.all([
    collection(COLLECTIONS.BUSES).select('status', 'trackingSource', 'driverId', 'currentTripId').get(),
    collection(COLLECTIONS.ROUTES).select('routeCode', 'routeName', 'status').get(),
    collection(COLLECTIONS.STOPS).count().get(),
    collection(COLLECTIONS.USERS).where('role', '==', 'student').count().get(),
    collection(COLLECTIONS.GPS_DEVICES).select('status', 'lastSeenAt', 'assignedBusId', 'updatedAt').get(),
    collection(COLLECTIONS.TRIPS).where('status', '==', 'in_progress').select('busId', 'routeId').get(),
    collection(COLLECTIONS.TRIPS).where('status', '==', 'scheduled').count().get(),
    collection(COLLECTIONS.TRIPS).where('status', '==', 'delayed').count().get(),
    getTransitSettings(),
    rtdb.ref(RTDB_PATHS.LIVE_LOCATIONS).once('value').catch(() => null),
  ]);
  const status = (docs: FirebaseFirestore.QueryDocumentSnapshot[], value: string) =>
    docs.filter((doc) => doc.get('status') === value).length;
  const available = new Set(buses.docs.filter((doc) => ['active', 'delayed'].includes(doc.get('status'))).map((doc) => doc.id));
  const eligible = new Set<string>(active.docs.map((doc) => doc.get('busId')).filter((value) => available.has(value)));
  const trips = active.docs.map((doc) => ({ id: doc.id, busId: doc.get('busId') as string, routeId: doc.get('routeId') as string }));
  const simulation = await allowedSimulation(settings);
  const current = gps ? projectTransitLocations(
    trips, eligible, await mergeMobileLocations(gps.val() ?? {}, buses.docs), now, settings.staleGpsThresholdSeconds, simulation,
  ) : null;
  const fleet: FleetSnapshot = {
    registeredBuses: buses.size, activeBuses: status(buses.docs, 'active'), availableBuses: available.size,
    registeredRoutes: routes.size, activeRoutes: status(routes.docs, 'active'), registeredStops: stops.data().count,
    registeredStudents: students.data().count, registeredGpsDevices: devices.size, enabledGpsDevices: status(devices.docs, 'active'),
    activeTrips: active.size, scheduledTrips: scheduled.data().count, delayedTrips: delayed.data().count,
    telemetry: countTelemetry(eligible, current ? Object.values(current) : null),
  };
  const routeLabels = new Map(routes.docs.map((doc) => [
    doc.id, [doc.get('routeCode'), doc.get('routeName')].filter(Boolean).join(' · '),
  ]));
  const enabledDevices = devices.docs.filter((doc) => doc.get('status') === 'active');
  const heartbeats = enabledDevices.map(doc => deviceHeartbeat(doc, gps?.val() ?? {}));
  const fresh = heartbeats.filter(at => at !== null && now - at <= settings.staleGpsThresholdSeconds * 1000).length;
  const stale = heartbeats.filter(at => at !== null && now - at > settings.staleGpsThresholdSeconds * 1000).length;
  return { fleet, routeLabels, inactiveBuses: status(buses.docs, 'inactive'), maintenanceBuses: status(buses.docs, 'maintenance'), fresh, stale };
}
