import { ReportPeriod } from '@captain-campus/shared_types';

const minute = 60_000;
const day = 24 * 60 * minute;
const indiaOffset = 330 * minute;
const calendar = (time: number) => new Date(time).toISOString().slice(0, 10);

export const kolkataDate = (time: number) => calendar(time + indiaOffset);

export function reportingWindow(preset: ReportPeriod, now = Date.now()) {
  const today = Date.parse(kolkataDate(now));
  const monthStart = Date.parse(kolkataDate(now).slice(0, 7) + '-01');
  const month = new Date(monthStart);
  month.setUTCMonth(month.getUTCMonth() + 1);
  const start = preset === 'month' ? monthStart : today - (preset === 'last7' ? 6 * day : 0);
  const end = preset === 'month' ? month.getTime() : today + day;
  const dates = Array.from({ length: (end - start) / day }, (_, i) => calendar(start + i * day));
  return {
    period: { preset, timeZone: 'Asia/Kolkata' as const, startDate: dates[0], endDate: dates[dates.length - 1] },
    dates, startMs: start - indiaOffset, endMs: end - indiaOffset,
    // Legacy ISO strings may store offsets. Read a bounded date prefix window and check the exact instants.
    queryFrom: calendar(start - 2 * day), queryUntil: calendar(end + 2 * day),
  };
}
