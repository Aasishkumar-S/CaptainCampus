import { mergeMobileLocations } from '../services/driverTracking';
import { Router } from 'express';
import { z } from 'zod';
import { Bus, COLLECTIONS, LiveLocation, Route, RTDB_PATHS, Stop, Trip } from '@captain-campus/shared_types';
import { db, rtdb } from '../config/firebase';
import { verifyFirebaseToken } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { haversineDistanceM } from '../utils/haversine';
import { successResponse } from '../utils/responseHelpers';
import { allowedSimulation, validLocation } from '../utils/transitLocations';
import { boardingStopIds, documentId } from './boarding';
import { getTransitSettings } from './settings';

const router = Router();
const request = z.object({
  preferredStopId: documentId,
  preferredRouteId: documentId.optional(),
  destinationStopId: documentId.optional(),
  studentLatitude: z.number().min(-90).max(90).optional(),
  studentLongitude: z.number().min(-180).max(180).optional(),
  maxWalkingDistanceMeters: z.number().positive().optional(),
}).refine((value) => (value.studentLatitude === undefined) === (value.studentLongitude === undefined),
  'Provide both coordinates or neither.');

router.post('/', verifyFirebaseToken, asyncHandler(async (req, res) => {
  const input = request.parse(req.body);
  const [eligible, settings, routesSnap, tripsSnap, busesSnap, stopsSnap, telemetry, simulation] = await Promise.all([
    boardingStopIds(), getTransitSettings(),
    db.collection(COLLECTIONS.ROUTES).where('status', '==', 'active').get(),
    db.collection(COLLECTIONS.TRIPS).where('status', '==', 'in_progress').get(),
    db.collection(COLLECTIONS.BUSES).where('status', 'in', ['active', 'delayed']).get(),
    db.collection(COLLECTIONS.STOPS).where('status', 'in', ['active', 'temporary']).get(),
    rtdb.ref(RTDB_PATHS.LIVE_LOCATIONS).once('value'),
    allowedSimulation(),
  ]);
  const original = stopsSnap.docs.find((doc) => doc.id === input.preferredStopId)?.data() as Stop | undefined;
  if (!original || !eligible.has(input.preferredStopId)) {
    throw new AppError('Choose an eligible pickup stop other than the college destination.', 400, 'INELIGIBLE_BOARDING_STOP');
  }
  const routes = new Map(routesSnap.docs.map((doc) => [doc.id, doc.data() as Route]));
  const intended = input.preferredRouteId ? routes.get(input.preferredRouteId) : undefined;
  if (input.preferredRouteId && !intended?.stopSequence?.some((entry) => entry.stopId === original.stopId && entry.isPickup)) {
    throw new AppError('Choose an active line that picks up at your boarding stop.', 400, 'STOP_NOT_ON_ROUTE');
  }
  const destinationId = input.destinationStopId ?? settings.campus?.stopId;
  if (!destinationId || !stopsSnap.docs.some((doc) => doc.id === destinationId)) {
    throw new AppError('The destination is unavailable.', 409, 'DESTINATION_UNAVAILABLE');
  }
  const buses = new Map(busesSnap.docs.map((doc) => [doc.id, doc.data() as Bus]));
  const stops = new Map(stopsSnap.docs.map((doc) => [doc.id, doc.data() as Stop]));
  const locations = await mergeMobileLocations(telemetry.val() ?? {}, busesSnap.docs);
  const now = Date.now();
  const recommendations = tripsSnap.docs.flatMap((doc) => {
    const trip = doc.data() as Trip;
    if (input.preferredRouteId && input.preferredRouteId !== trip.routeId) return [];
    const route = routes.get(trip.routeId);
    const shuttle = buses.get(trip.busId);
    const location = locations[trip.busId];
    if (!shuttle || !route || !validLocation(location, now) || location.tripId !== doc.id ||
        now - location.timestamp > settings.staleGpsThresholdSeconds * 1000 ||
        (location.source === 'simulator' && !simulation)) return [];
    const sequence = [...(route.stopSequence ?? [])].sort((a, b) => a.sequence - b.sequence);
    const pickup = sequence.findIndex((entry) => entry.stopId === original.stopId && entry.isPickup);
    const destination = sequence.findIndex((entry) => entry.stopId === destinationId && entry.isDropoff);
    if (pickup < 0 || destination <= pickup) return [];
    const distances = sequence.map(({ stopId }) => {
      const stop = stops.get(stopId);
      return stop ? haversineDistanceM(location.latitude, location.longitude, stop.latitude, stop.longitude) : NaN;
    });
    if (distances.some((distance) => !Number.isFinite(distance))) return [];
    const closest = distances.indexOf(Math.min(...distances));
    if (closest > pickup) return [];
    const fromOffset = sequence[closest].scheduledOffset;
    const toOffset = sequence[pickup].scheduledOffset;
    const duration = route.estimatedDuration;
    let eta: number | undefined;
    if (closest === pickup) {
      if (distances[pickup] <= 50) eta = 0;
    } else if (fromOffset !== undefined && toOffset !== undefined && toOffset > fromOffset) {
      eta = Math.ceil(toOffset - fromOffset);
    } else if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
      eta = Math.ceil((pickup - closest) * duration / (sequence.length - 1));
    }
    if (eta === undefined || eta > settings.maxWaitingMinutes) return [];
    return [{
      type: 'next_bus_same_stop', busId: trip.busId, busNumber: shuttle.busNumber,
      routeId: trip.routeId, routeCode: route.routeCode, routeName: route.routeName,
      departureStopId: original.stopId, departureStopName: original.name,
      etaMinutes: eta, estimatedDepartureTime: new Date(now + eta * 60000).toISOString(),
      simulated: location.source === 'simulator',
      advice: 'The shuttle has fresh telemetry. Arrival remains an estimate.',
    }];
  }).sort((a, b) => a.etaMinutes - b.etaMinutes);

  const { studentLatitude, studentLongitude } = input;
  const radius = Math.min(input.maxWalkingDistanceMeters ?? settings.maxWalkingDistanceMeters, settings.maxWalkingDistanceMeters);
  const nearbyStops = studentLatitude === undefined || studentLongitude === undefined ? [] :
    stopsSnap.docs.flatMap((doc) => {
      if (doc.id === original.stopId || !eligible.has(doc.id)) return [];
      const stop = doc.data() as Stop;
      const servesDestination = [...routes.entries()].some(([routeId, route]) => {
        if (input.preferredRouteId && input.preferredRouteId !== routeId) return false;
        const pickup = route.stopSequence?.find((entry) => entry.stopId === doc.id && entry.isPickup);
        return pickup && route.stopSequence.some((entry) => entry.stopId === destinationId && entry.isDropoff && entry.sequence > pickup.sequence);
      });
      const distance = haversineDistanceM(studentLatitude, studentLongitude, stop.latitude, stop.longitude);
      return servesDestination && Number.isFinite(distance) && distance <= radius
        ? [{ stopId: doc.id, name: stop.name, distanceMeters: Math.round(distance) }] : [];
    }).sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, 5);
  res.json(successResponse({
    originalStopId: original.stopId, recommendations, nearbyStops,
    walkingRouteVerified: false,
  }));
}));

export default router;
