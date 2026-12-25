import { countTelemetry, countTripDates } from '../utils/operationalMetrics';
import { kolkataDate, reportingWindow } from '../utils/reportPeriod';

describe('operational report dates and measurements', () => {
  it('uses Kolkata midnight and the correct leap-month boundaries', () => {
    const now = Date.parse('2024-01-31T18:30:00.000Z');
    const month = reportingWindow('month', now);
    expect(month.period).toEqual({
      preset: 'month', timeZone: 'Asia/Kolkata', startDate: '2024-02-01', endDate: '2024-02-29',
    });
    expect(month.dates).toHaveLength(29);
    expect(new Date(month.startMs).toISOString()).toBe('2024-01-31T18:30:00.000Z');
    expect(new Date(month.endMs).toISOString()).toBe('2024-02-29T18:30:00.000Z');
    expect(kolkataDate(now - 1)).toBe('2024-01-31');
    expect(reportingWindow('last7', now).period.startDate).toBe('2024-01-26');
  });

  it('includes the first instant, excludes the next midnight and keeps empty days', () => {
    const period = reportingWindow('last7', Date.parse('2026-07-01T03:00:00Z'));
    const metrics = countTripDates(period, [
      { scheduledStart: '2026-06-24T18:29:59.999Z', status: 'cancelled' },
      { scheduledStart: '2026-06-25T00:00:00+05:30', status: 'completed', routeId: 'route-a' },
      { scheduledStart: '2026-06-24T20:00:00-04:00', status: 'scheduled', routeId: 'route-b' },
      { scheduledStart: '2026-07-01T18:30:00Z', status: 'cancelled' },
      { scheduledStart: 'unavailable', status: 'completed' },
    ], new Map([['route-a', 'KRCT A'], ['route-b', 'KRCT B']]));
    expect(metrics.trips).toMatchObject({ completed: 1, scheduled: 1, cancelled: 0 });
    expect(metrics.byDate).toHaveLength(7);
    expect(metrics.byDate[0]).toEqual({ date: '2026-06-25', total: 2, completed: 1 });
    expect(metrics.byDate[6]).toEqual({ date: '2026-07-01', total: 0, completed: 0 });
    expect(metrics.byRoute).toHaveLength(2);
  });

  it('counts unique tracked buses and distinguishes zero results from unavailable telemetry', () => {
    const buses = new Set(['a', 'b', 'c']);
    expect(countTelemetry(buses, null)).toBeNull();
    expect(countTelemetry(new Set(), [])).toEqual({ eligible: 0, fresh: 0, stale: 0, unavailable: 0, simulated: 0 });
    expect(countTelemetry(buses, [
      { busId: 'a', isStale: true, source: 'simulator' },
      { busId: 'a', isStale: true, source: 'simulator' },
      { busId: 'c', isStale: false, source: 'esp32' },
      { busId: 'orphan', isStale: false, source: 'esp32' },
    ])).toEqual({ eligible: 3, fresh: 1, stale: 1, unavailable: 1, simulated: 1 });
  });
});
