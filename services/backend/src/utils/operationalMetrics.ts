import { FleetSnapshot, OperationalReport, ReportTripStatus, reportTripStatuses, TripTotals } from '@captain-campus/shared_types';
import { kolkataDate, reportingWindow } from './reportPeriod';

interface TripRow { scheduledStart?: string; status?: string; routeId?: string }

export function countTripDates(
  window: ReturnType<typeof reportingWindow>, records: TripRow[], routeLabels: ReadonlyMap<string, string>,
): Pick<OperationalReport, 'trips' | 'byDate' | 'byRoute'> {
  const trips = Object.fromEntries(reportTripStatuses.map((key) => [key, 0])) as TripTotals;
  const byDate = new Map(window.dates.map((date) => [date, { date, total: 0, completed: 0 }]));
  const byRoute = new Map<string, OperationalReport['byRoute'][number]>();
  for (const record of records) {
    const time = Date.parse(record.scheduledStart ?? '');
    if (!Number.isFinite(time) || time < window.startMs || time >= window.endMs) continue;
    const status = reportTripStatuses.includes(record.status as ReportTripStatus) ? record.status as ReportTripStatus : 'unknown';
    trips[status]++;
    const date = byDate.get(kolkataDate(time))!;
    date.total++;
    const label = routeLabels.get(record.routeId ?? '') || 'Route unavailable';
    const routeKey = record.routeId ?? '';
    const route = byRoute.get(routeKey) ?? { routeLabel: label, total: 0, completed: 0 };
    route.total++;
    if (status === 'completed') {
      date.completed++;
      route.completed++;
    }
    byRoute.set(routeKey, route);
  }
  return {
    trips, byDate: [...byDate.values()],
    byRoute: [...byRoute.values()].sort((a, b) => b.total - a.total || a.routeLabel.localeCompare(b.routeLabel)),
  };
}

export function countTelemetry(eligible: ReadonlySet<string>, locations: Array<{ busId: string; isStale: boolean; source: string }> | null): FleetSnapshot['telemetry'] {
  if (locations === null) return null;
  const current = new Map(locations.filter(({ busId }) => eligible.has(busId)).map((location) => [location.busId, location]));
  const points = [...current.values()];
  const stale = points.filter((point) => point.isStale).length;
  return {
    eligible: eligible.size, fresh: points.length - stale, stale, unavailable: eligible.size - points.length,
    simulated: points.filter((point) => point.source === 'simulator').length,
  };
}
