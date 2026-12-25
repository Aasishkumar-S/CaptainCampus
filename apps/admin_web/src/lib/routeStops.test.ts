import { QueryClient } from '@tanstack/react-query';
import type { Route } from '@captain-campus/shared_types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeDetailQuery, routeSummaryQuery } from '../hooks/useRoutes';
import { orderedRouteStops, serializeRouteStops } from './routeStops';

vi.mock('./firebase', () => ({ auth: { currentUser: null } }));
afterEach(() => vi.unstubAllGlobals());

const ids = ['origin', 'stop-b', 'stop-c', 'krct-fixture'];
const route = {
  routeId: 'synthetic-route',
  stopSequence: ids.map((stopId, index) => ({
    stopId, sequence: index + 1, scheduledOffset: index * 7, isPickup: index !== 1, isDropoff: index !== 2,
  })),
} as Route;

describe('admin route contracts', () => {
  it('loads a summary first and fetches details independently when opening and reopening', async () => {
    const summary = { routeId: route.routeId, stopCount: 4 };
    const fetchMock = vi.fn().mockImplementation(async (url: string) => Response.json({
      success: true, data: url.endsWith('/routes') ? [summary] : route,
    }));
    vi.stubGlobal('fetch', fetchMock);
    const cache = new QueryClient();
    expect(await cache.fetchQuery(routeSummaryQuery)).toEqual([summary]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const detail = routeDetailQuery(route.routeId);
    expect(orderedRouteStops(await cache.fetchQuery(detail)).map(({ stopId }) => stopId)).toEqual(ids);
    await cache.invalidateQueries({ queryKey: ['routes'] });
    expect(await cache.fetchQuery(detail)).toEqual(route);
    const refreshed = new QueryClient();
    expect(await refreshed.fetchQuery(routeSummaryQuery)).toEqual([summary]);
    expect(await refreshed.fetchQuery(detail)).toEqual(route);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('preserves existing metadata during reordering and retains the selected endpoints', () => {
    const reordered = [ids[0], ids[2], ids[1], ids[3]];
    const result = serializeRouteStops(reordered, new Set(ids), route.stopSequence);
    expect(result.originStopId).toBe(ids[0]);
    expect(result.destinationStopId).toBe('krct-fixture');
    expect(result.stopSequence).toEqual([0, 2, 1, 3].map((index, position) => ({
      ...route.stopSequence[index], sequence: position + 1,
    })));
  });

  it('rejects duplicate, missing and insufficient stop selections', () => {
    expect(() => serializeRouteStops([ids[0], ids[0]], new Set(ids))).toThrow('only once');
    expect(() => serializeRouteStops([ids[0], 'missing'], new Set(ids))).toThrow('missing stops');
    expect(() => serializeRouteStops([ids[0]], new Set(ids))).toThrow('at least two');
  });
});
