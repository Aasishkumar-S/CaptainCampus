import type { LiveLocationWithStatus } from '@captain-campus/shared_types';
export type FleetLocations = Record<string, LiveLocationWithStatus>;
export type FleetState = { epoch: string; sequence: number; locations: FleetLocations };
export type FrameResult = { state: FleetState; resync: false } | { state: null; resync: true } | null;

function validLocation(id: string, value: unknown): value is LiveLocationWithStatus {
  if (!value || typeof value !== 'object') return false;
  const location = value as LiveLocationWithStatus;
  return location.busId === id && Number.isFinite(location.latitude) && Math.abs(location.latitude) <= 90 &&
    Number.isFinite(location.longitude) && Math.abs(location.longitude) <= 180 && Number.isFinite(location.timestamp) &&
    typeof location.isStale === 'boolean' && ['gps_device', 'phone_gps', 'esp32', 'simulator'].includes(location.source);
}

// A full frame replaces membership. A delta is applied exactly once in sequence; a gap
// clears the projection until the server sends a new full frame.
export function applyFleetFrame(previous: FleetState | null, raw: unknown): FrameResult {
  if (!raw || typeof raw !== 'object') return { state: null, resync: true };
  const { epoch, sequence, full, locations } = raw as Record<string, unknown>;
  if (typeof epoch !== 'string' || !Number.isSafeInteger(sequence) || Number(sequence) < 1 || typeof full !== 'boolean' ||
      !locations || typeof locations !== 'object' || Array.isArray(locations)) return { state: null, resync: true };
  const seq = sequence as number;
  if (previous?.epoch === epoch && seq <= previous.sequence) return null;
  if (!full && (!previous || previous.epoch !== epoch || seq !== previous.sequence + 1)) return { state: null, resync: true };
  const next = new Map<string, LiveLocationWithStatus>(Object.entries(full ? {} : previous!.locations));
  for (const [id, value] of Object.entries(locations)) {
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(id)) return { state: null, resync: true };
    if (value === null) next.delete(id);
    else if (validLocation(id, value)) next.set(id, value);
    else return { state: null, resync: true };
  }
  return { state: { epoch, sequence: seq, locations: Object.fromEntries(next) }, resync: false };
}
