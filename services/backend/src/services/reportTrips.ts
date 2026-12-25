import { COLLECTIONS, ReportPeriod } from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { countTripDates } from '../utils/operationalMetrics';
import { reportingWindow } from '../utils/reportPeriod';

export async function getReportTrips(preset: ReportPeriod, routeLabels: Promise<ReadonlyMap<string, string>>, now: number) {
  const window = reportingWindow(preset, now);
  const [trips, labels] = await Promise.all([
    db.collection(COLLECTIONS.TRIPS)
      .where('scheduledStart', '>=', window.queryFrom).where('scheduledStart', '<', window.queryUntil)
      .select('scheduledStart', 'status', 'routeId').get(),
    routeLabels,
  ]);
  return { period: window.period, ...countTripDates(window, trips.docs.map((doc) => doc.data()), labels) };
}
