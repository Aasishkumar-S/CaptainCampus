import { ARRIVAL_REMINDER_MINUTES, LiveLocation, Route, Stop } from '@captain-campus/shared_types';
import { haversineDistanceM } from '../utils/haversine';

export const maxAlertAgeMs = 45_000;
const validStop = (stop: Stop | undefined): stop is Stop => !!stop && ['active', 'temporary'].includes(stop.status) &&
  Number.isFinite(stop.latitude) && Math.abs(stop.latitude) <= 90 && Number.isFinite(stop.longitude) && Math.abs(stop.longitude) <= 180;

export function alertFresh(location: LiveLocation | undefined, now: number, staleSeconds: number): location is LiveLocation {
  return !!location && ['phone_gps', 'esp32', 'gps_device'].includes(location.source) &&
    Number.isFinite(location.latitude) && Math.abs(location.latitude) <= 90 && Number.isFinite(location.longitude) && Math.abs(location.longitude) <= 180 &&
    Number.isFinite(location.timestamp) && Number.isFinite(location.serverTimestamp) && location.timestamp <= now + 5_000 &&
    location.serverTimestamp! <= now + 5_000 && now - location.timestamp <= Math.min(maxAlertAgeMs, staleSeconds * 1000) &&
    now - location.serverTimestamp! <= maxAlertAgeMs && Math.abs(location.serverTimestamp! - location.timestamp) <= 30_000 &&
    (location.accuracy === undefined ? location.source !== 'phone_gps' : Number.isFinite(location.accuracy) && location.accuracy > 0 && location.accuracy <= 50);
}

export interface ArrivalGeometry {
  route: Route;
  points: Array<{ stop: Stop; pickup: boolean; distance: number }>;
  signature: string;
}

export function arrivalGeometry(route: Route, stops: ReadonlyMap<string, Stop>): ArrivalGeometry | undefined {
  const entries = [...(route.stopSequence ?? [])].sort((a, b) => a.sequence - b.sequence);
  if (route.status !== 'active' || !['inbound', 'outbound', 'circular'].includes(route.direction) ||
      entries.length < 2 || entries.length > 60 || entries[0].stopId !== route.originStopId ||
      entries.at(-1)?.stopId !== route.destinationStopId || new Set(entries.map(e => e.sequence)).size !== entries.length) return;
  const points: ArrivalGeometry['points'] = [];
  let distance = 0;
  for (const entry of entries) {
    const stop = stops.get(entry.stopId);
    if (!validStop(stop)) return;
    const previous = points.at(-1)?.stop;
    if (previous) {
      const length = haversineDistanceM(previous.latitude, previous.longitude, stop.latitude, stop.longitude);
      if (!Number.isFinite(length) || length < 10) return;
      distance += length;
    }
    points.push({ stop, pickup: entry.isPickup === true, distance });
  }
  const signature = JSON.stringify([route.direction, route.originStopId, route.destinationStopId,
    points.map(p => [p.stop.stopId, p.stop.latitude, p.stop.longitude, p.stop.status, p.pickup])]);
  return { route, points, signature };
}

function project(geometry: ArrivalGeometry, location: LiveLocation): number | undefined {
  const accuracy = location.accuracy ?? 25;
  const scale = 111_195;
  const longitudeScale = scale * Math.cos(location.latitude * Math.PI / 180);
  const candidates: Array<{ distance: number; cross: number }> = [];
  for (let i = 1; i < geometry.points.length; i++) {
    const a = geometry.points[i - 1], b = geometry.points[i];
    const ax = (a.stop.longitude - location.longitude) * longitudeScale;
    const ay = (a.stop.latitude - location.latitude) * scale;
    const dx = (b.stop.longitude - a.stop.longitude) * longitudeScale;
    const dy = (b.stop.latitude - a.stop.latitude) * scale;
    const fraction = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy)));
    const cross = Math.hypot(ax + fraction * dx, ay + fraction * dy);
    if (cross <= Math.max(35, accuracy + 20)) candidates.push({ distance: a.distance + fraction * (b.distance - a.distance), cross });
  }
  candidates.sort((a, b) => a.cross - b.cross);
  const best = candidates[0];
  // At ambiguous intersections or parallel/return legs, fail closed.
  if (!best || candidates.some(c => c.cross <= best.cross + accuracy && Math.abs(c.distance - best.distance) > Math.max(30, accuracy * 2))) return;
  return best.distance;
}

export function approachingStops(geometry: ArrivalGeometry, previous: LiveLocation, latest: LiveLocation, campusStopId: string,
  now: number, staleSeconds: number) {
  if (!geometry.points.some(p => p.stop.stopId === campusStopId) || !alertFresh(latest, now, staleSeconds) ||
      !alertFresh(previous, now, staleSeconds) || previous.tripId !== latest.tripId || previous.busId !== latest.busId || previous.source !== latest.source) return [];
  const dt = (latest.timestamp - previous.timestamp) / 1000;
  if (dt < 4 || dt > 45) return [];
  const from = project(geometry, previous), to = project(geometry, latest);
  if (from === undefined || to === undefined) return [];
  const displacement = to - from;
  const uncertainty = Math.hypot(previous.accuracy ?? 25, latest.accuracy ?? 25);
  const speed = displacement / dt;
  if (displacement <= Math.max(12, uncertainty) || speed < 1 || speed > 25) return [];
  return geometry.points.flatMap(point => {
    const remaining = point.distance - to;
    const seconds = remaining / speed;
    const repeated = geometry.points.filter(p => p.stop.stopId === point.stop.stopId).length > 1;
    return point.pickup && point.stop.stopId !== campusStopId && !repeated && remaining > Math.max(20, latest.accuracy ?? 25) && seconds <= ARRIVAL_REMINDER_MINUTES * 60
      ? [{ stop: point.stop, etaSeconds: seconds }] : [];
  });
}
