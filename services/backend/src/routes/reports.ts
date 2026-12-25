import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  COLLECTIONS, OperationalReport, ReportPeriod, reportFleetMetrics, reportPeriods,
  reportTripLabels, reportTripStatuses, unmeasuredReportMetrics,
} from '@captain-campus/shared_types';
import { verifyFirebaseToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/rbac';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { getFleetSnapshot } from '../services/fleetSnapshot';
import { getReportTrips } from '../services/reportTrips';
import { kolkataDate } from '../utils/reportPeriod';
import { successResponse } from '../utils/responseHelpers';
import { csvCell } from '../utils/studentCsv';
import { operationalPdf } from '../utils/operationalPdf';
import { writeAuditLog } from '../utils/auditLogger';

const query = z.object({ period: z.enum(reportPeriods).default('today') }).strict();
const fileQuery = query.extend({ snapshotId: z.guid().optional() });
const snapshots = new Map<string, OperationalReport>();
const inFlight = new Map<ReportPeriod, Promise<OperationalReport>>();
const snapshotTtl = 10 * 60 * 1000;

async function loadReport(preset: ReportPeriod): Promise<OperationalReport> {
  const now = Date.now();
  const current = getFleetSnapshot(now);
  const [snapshot, trips] = await Promise.all([
    current,
    getReportTrips(preset, current.then((value) => value.routeLabels), now),
  ]);
  const result: OperationalReport = {
    snapshotId: randomUUID(), generatedAt: new Date(now).toISOString(), fleet: snapshot.fleet, ...trips,
  };
  for (const [id, report] of snapshots) {
    if (now - Date.parse(report.generatedAt) >= snapshotTtl || snapshots.size >= 96) snapshots.delete(id);
  }
  snapshots.set(result.snapshotId, result);
  return result;
}

function report(preset: ReportPeriod): Promise<OperationalReport> {
  const pending = inFlight.get(preset);
  if (pending) return pending;
  const next = loadReport(preset).finally(() => inFlight.delete(preset));
  inFlight.set(preset, next);
  return next;
}

function csv(data: OperationalReport): string {
  const period = data.period.startDate + ' to ' + data.period.endDate;
  const rows: string[][] = [
    ['Section', 'Period or category', 'Metric', 'Value', 'Unit', 'Definition'],
    ['Report', period, 'Reporting time zone', data.period.timeZone, '', 'Period includes both dates.'],
    ['Report', period, 'Generated at', data.generatedAt, 'UTC ISO 8601', 'Time when records were read.'],
    ...reportFleetMetrics.map(({ key, label, unit, definition }) =>
      ['Current snapshot', 'As of generation', label, String(data.fleet[key]), unit, definition]),
    ...(['fresh', 'stale', 'unavailable', 'simulated'] as const).map((state) =>
      ['Current telemetry', 'As of generation', state, String(data.fleet.telemetry?.[state] ?? 'Unavailable'),
        'buses', 'In-service buses with a trip in progress. Simulated readings are included in freshness totals.']),
    ...reportTripStatuses.map((status) =>
      ['Trip statuses', period, reportTripLabels[status], String(data.trips[status]), 'trips', 'Grouped by scheduled start; current recorded status.']),
    ...data.byDate.flatMap(({ date, total, completed }) => [
      ['Trips by date', date, 'Total', String(total), 'trips', 'Scheduled start in Asia/Kolkata.'],
      ['Trips by date', date, 'Completed', String(completed), 'trips', 'Scheduled start in Asia/Kolkata; current completed status.'],
    ]),
    ...data.byRoute.flatMap(({ routeLabel, total, completed }) => [
      ['Trips by route', routeLabel, 'Total', String(total), 'trips', period],
      ['Trips by route', routeLabel, 'Completed', String(completed), 'trips', period],
    ]),
    ...unmeasuredReportMetrics.map(({ label, unit, reason }) =>
      ['Measurements', period, label, 'Not measured', unit, reason]),
  ];
  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const router = Router();
router.use(verifyFirebaseToken, requireAdmin, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/', asyncHandler(async (req, res) => {
  const { period } = query.parse(req.query);
  res.json(successResponse(await report(period)));
}));

router.get(['/export.csv', '/export.pdf'], asyncHandler(async (req, res) => {
  const format = req.path.endsWith('.pdf') ? 'pdf' : 'csv';
  const { period, snapshotId } = fileQuery.parse(req.query);
  const data = snapshotId ? snapshots.get(snapshotId) : await report(period);
  if (!data || data.period.preset !== period || Date.now() - Date.parse(data.generatedAt) >= snapshotTtl) {
    throw new AppError('This report snapshot has expired. Refresh the report before exporting.', 409, 'REPORT_SNAPSHOT_EXPIRED');
  }
  const file = format === 'pdf' ? await operationalPdf(data) : csv(data);
  await writeAuditLog({
    actorId: req.user!.uid, actorRole: req.user!.role, action: 'operations_report.exported',
    affectedCollection: COLLECTIONS.TRIPS, affectedDocId: 'operational-report',
    after: { format, preset: period, startDate: data.period.startDate, endDate: data.period.endDate },
  });
  const generatedDate = kolkataDate(Date.parse(data.generatedAt));
  const filename = `captain-campus-operations-${period}-${generatedDate}.${format}`;
  res.set('Content-Disposition', `attachment; filename="${filename}"`)
    .set('Access-Control-Expose-Headers', 'Content-Disposition')
    .set('Content-Type', format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8').send(file);
}));

export default router;
