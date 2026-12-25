import { LiveLocation, Route, Stop } from '@captain-campus/shared_types';
import { arrivalGeometry, approachingStops } from '../services/arrivalProgress';

const now = 1_800_000_000_000;
const stop = (stopId: string, latitude: number, longitude = 78) => ({ stopId, latitude, longitude, name: stopId, status: 'active' } as Stop);
const points = [stop('origin', 10), stop('pickup', 10.035), stop('campus', 10.05)];
const route = (stops = points) => ({ routeId: 'r', direction: 'inbound', status: 'active', originStopId: stops[0].stopId,
  destinationStopId: stops.at(-1)!.stopId, stopSequence: stops.map((s, i) => ({ stopId: s.stopId, sequence: i + 1, isPickup: true, isDropoff: true })) } as Route);
const geometry = arrivalGeometry(route(), new Map(points.map(p => [p.stopId, p])))!;
function sample(latitude: number, age: number, overrides: Partial<LiveLocation> = {}): LiveLocation {
  return { busId: 'b', tripId: 't', source: 'phone_gps', latitude, longitude: 78, accuracy: 8, timestamp: now - age, serverTimestamp: now - age, ...overrides };
}
const evaluate = (previous: LiveLocation, latest: LiveLocation) => approachingStops(geometry, previous, latest, 'campus', now, 180);

describe('Conservative five-minute route progression', () => {
  it('crosses the threshold once the forward ETA is within five minutes', () => {
    expect(evaluate(sample(10.003, 10_000), sample(10.004, 0))).toEqual([]);
    const result = evaluate(sample(10.004, 10_000), sample(10.0051, 0));
    expect(result.map(x => x.stop.stopId)).toEqual(['pickup']);
    expect(result[0].etaSeconds).toBeGreaterThan(0);
    expect(result[0].etaSeconds).toBeLessThanOrEqual(300);
  });
  it('supports accepted hardware fixes without accuracy and suppresses reverse/passed progress', () => {
    const hardware = { source: 'esp32' as const, accuracy: undefined };
    expect(evaluate(sample(10.004, 10000, hardware), sample(10.0051, 0, hardware))).toHaveLength(1);
    expect(evaluate(sample(10.0051, 10000), sample(10.004, 0))).toEqual([]);
    expect(evaluate(sample(10.035, 10000), sample(10.036, 0))).toEqual([]);
    expect(evaluate(sample(10.004, 10000), sample(10.00401, 0))).toEqual([]);
  });
  it('rejects stale, old server receipts, wrong trips, inaccurate and off-route fixes', () => {
    for (const latest of [sample(10.0051, 50000), sample(10.0051, 0, { accuracy: 75 }), sample(10.0051, 0, { longitude: 78.01 }),
      sample(10.0051, 0, { tripId: 'other' }), sample(10.0051, 0, { serverTimestamp: undefined }), sample(10.0051, 0, { source: 'simulator' })])
      expect(evaluate(sample(10.004, 10000), latest)).toEqual([]);
    expect(approachingStops(geometry, sample(10.004, 10000), sample(10.0051, 0), 'campus', now, 5)).toEqual([]);
  });
  it('rejects ambiguous overlapping return legs and non-pickup or campus stops', () => {
    const loop = [stop('a', 10), stop('b', 10.04), stop('pickup', 10.02), stop('campus', 10.05)];
    const ambiguous = arrivalGeometry(route(loop), new Map(loop.map(s => [s.stopId, s])))!;
    expect(approachingStops(ambiguous, sample(10.023, 10000), sample(10.024, 0), 'campus', now, 180)).toEqual([]);
    const noPickup = route(); noPickup.stopSequence[1].isPickup = false;
    const noPickupGeometry = arrivalGeometry(noPickup, new Map(points.map(s => [s.stopId, s])))!;
    expect(approachingStops(noPickupGeometry, sample(10.004, 10000), sample(10.0051, 0), 'campus', now, 180)).toEqual([]);
  });
});
