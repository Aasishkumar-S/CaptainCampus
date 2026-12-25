import type { Route, StopSequenceEntry } from '@captain-campus/shared_types';

export function orderedRouteStops(route: Route): StopSequenceEntry[] {
  return [...(route.stopSequence ?? [])].sort((a, b) => a.sequence - b.sequence);
}

export function serializeRouteStops(
  ids: string[],
  availableIds: ReadonlySet<string>,
  previous: StopSequenceEntry[] = [],
): Pick<Route, 'stopSequence' | 'originStopId' | 'destinationStopId'> {
  if (ids.length < 2) throw new Error('Select at least two stops for this route.');
  if (new Set(ids).size !== ids.length) throw new Error('Each stop can appear only once.');
  if (ids.some((id) => !availableIds.has(id))) throw new Error('Remove any missing stops before saving.');
  const existing = new Map(previous.map((entry) => [entry.stopId, entry]));
  return {
    stopSequence: ids.map((stopId, index) => ({
      isPickup: true,
      isDropoff: true,
      ...existing.get(stopId),
      stopId,
      sequence: index + 1,
    })),
    originStopId: ids[0],
    destinationStopId: ids[ids.length - 1],
  };
}
