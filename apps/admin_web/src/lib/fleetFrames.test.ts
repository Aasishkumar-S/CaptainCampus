import { describe, expect, it } from 'vitest';
import { applyFleetFrame } from './fleetFrames';
const point = { busId: 'bus-a', latitude: 10, longitude: 78, timestamp: 100, source: 'phone_gps', isStale: false };
const frame = (sequence: number, full: boolean, locations: object, epoch = 'server-a') => ({ epoch, sequence, full, locations });
describe('fleet delivery frames', () => {
  it('handles initial snapshots, duplicates, stale updates and removals', () => {
    const initial = applyFleetFrame(null, frame(1, true, { 'bus-a': point }));
    expect(initial?.state?.locations['bus-a']).toEqual(point);
    const next = applyFleetFrame(initial!.state, frame(2, false, { 'bus-a': { ...point, isStale: true } }));
    expect(next?.state?.locations['bus-a'].isStale).toBe(true);
    expect(applyFleetFrame(next!.state, frame(1, true, {}))).toBeNull();
    expect(applyFleetFrame(next!.state, frame(3, false, { 'bus-a': null }))?.state?.locations).toEqual({});
  });
  it('requires a full resync on gaps, epoch changes and malformed samples', () => {
    const initial = applyFleetFrame(null, frame(1, true, { 'bus-a': point }))!.state;
    expect(applyFleetFrame(initial, frame(3, false, {}))?.resync).toBe(true);
    expect(applyFleetFrame(initial, frame(2, false, {}, 'server-b'))?.resync).toBe(true);
    expect(applyFleetFrame(initial, frame(1, true, {}, 'server-b'))?.state?.locations).toEqual({});
    expect(applyFleetFrame(initial, frame(2, true, { 'bus-a': { ...point, latitude: 999 } }))?.resync).toBe(true);
  });
});
