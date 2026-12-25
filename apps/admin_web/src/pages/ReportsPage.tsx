import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation } from '@tanstack/react-query';
import { Activity, Bus, CalendarDays, Download, Printer } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  type OperationalReport, type ReportPeriod, reportFleetMetrics, reportTripLabels,
  reportTripStatuses, unmeasuredReportMetrics,
} from '@captain-campus/shared_types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { StatCard } from '@/components/ui/StatCard';
import { useToast } from '@/components/ui/Toast';
import { TripVolumeChart } from '@/components/ui/TripVolumeChart';
import { useOperationalReport } from '@/hooks/useOperationalReport';
import { apiClient } from '@/lib/api';
import './operational-report.css';

const periods: Array<{ value: ReportPeriod; label: string }> = [
  { value: 'today', label: 'Today' }, { value: 'last7', label: 'Last 7 Days' }, { value: 'month', label: 'This Month' },
];
const timeFormat = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const gpsStates = ['fresh', 'stale', 'unavailable', 'simulated'] as const;
const gpsLabels = { fresh: 'Fresh location', stale: 'Stale location', unavailable: 'Location unavailable', simulated: 'Simulated locations' };

function DataTable({ title, headings, rows }: { title: string; headings: string[]; rows: Array<Array<string | number>> }) {
  return <table className="w-full text-left text-sm">
    <caption className="sr-only">{title}</caption>
    <thead><tr>{headings.map((heading) => <th key={heading} scope="col" className="px-2 py-2">{heading}</th>)}</tr></thead>
    <tbody>{rows.map((row, i) => <tr key={i} className="border-t border-slate-200 dark:border-slate-700">
      {row.map((item, j) => j === 0
        ? <th key={j} scope="row" className="px-2 py-2 font-medium break-words">{item}</th>
        : <td key={j} className="px-2 py-2 break-words">{item}</td>)}
    </tr>)}</tbody>
  </table>;
}

function ReportContent({ report, print = false }: { report: OperationalReport; print?: boolean }) {
  const totalTrips = Object.values(report.trips).reduce((total, value) => total + value, 0);
  const routeRows = report.byRoute.map((row) => [row.routeLabel, row.total, row.completed]);
  const statusRows = reportTripStatuses.filter((status) => status !== 'unknown' || report.trips.unknown > 0)
    .map((status) => [reportTripLabels[status], report.trips[status]]);
  return <>
    <p className="text-sm text-slate-600 dark:text-slate-300">
      {report.period.startDate} to {report.period.endDate} · Asia/Kolkata · Generated {timeFormat.format(new Date(report.generatedAt))}
    </p>
    <section className="space-y-3">
      <h3 className="text-lg font-semibold">Trips in the selected period</h3>
      <p className="text-sm text-slate-600 dark:text-slate-300">Grouped by scheduled start date. Status is the current recorded status.</p>
      {!print && <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard title="Trip records" value={totalTrips} icon={<CalendarDays size={20} />} />
        <StatCard title="Completed" value={report.trips.completed} icon={<Bus size={20} />} color="emerald" />
        <StatCard title="In progress" value={report.trips.in_progress} icon={<Activity size={20} />} color="blue" />
      </div>}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Card className="min-w-0"><CardHeader><CardTitle>Trips by date</CardTitle></CardHeader><CardContent>
          {!print && <TripVolumeChart days={report.byDate} />}
          {print || totalTrips > 0
            ? <details open={print}><summary className={print ? 'hidden' : 'cursor-pointer text-sm'}>View daily totals</summary>
              <DataTable title="Trips by date" headings={['Date (IST)', 'Trips', 'Completed']}
                rows={report.byDate.map((row) => [row.date, row.total, row.completed])} />
            </details> : null}
        </CardContent></Card>
        <Card className="min-w-0"><CardHeader><CardTitle>Trips by route</CardTitle></CardHeader><CardContent>
          {routeRows.length === 0 ? <p>No routes have trip records in this period.</p> : <>
            {!print && <div className="h-52 w-full" aria-label="Trips on up to eight busiest routes">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={report.byRoute.slice(0, 8)} margin={{ left: -16, right: 12 }}>
                  <XAxis dataKey="routeLabel" tick={false} />
                  <YAxis allowDecimals={false} />
                  <Tooltip contentStyle={{ color: '#0f172a' }} />
                  <Bar dataKey="total" name="Trips" fill="#4f46e5" isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>}
            <DataTable title="Trips by route" headings={['Route', 'Trips', 'Completed']} rows={routeRows} />
          </>}
        </CardContent></Card>
      </div>
      <Card><CardHeader><CardTitle>Trip status distribution</CardTitle></CardHeader>
        <CardContent><DataTable title="Trip status distribution" headings={['Status', 'Trips']} rows={statusRows} /></CardContent></Card>
    </section>
    <section className="space-y-3">
      <h3 className="text-lg font-semibold">Current fleet snapshot</h3>
      <p className="text-sm text-slate-600 dark:text-slate-300">Registry and GPS counts at generation time. The trip date filter applies only to the trip report.</p>
      <Card><CardContent className="overflow-x-auto pt-3">
        <DataTable title="Current fleet snapshot" headings={['Metric', 'Count', 'How counted']}
          rows={reportFleetMetrics.map(({ key, label, definition }) => [label, report.fleet[key], definition])} />
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Current GPS locations</CardTitle></CardHeader><CardContent>
        <p className="text-sm">In-service buses with a trip in progress. Simulated locations are included in freshness totals and also listed separately.</p>
        {report.fleet.telemetry === null ? <p className="pt-2">Telemetry service unavailable.</p> :
          <DataTable title="Current GPS locations" headings={['State', 'Buses']}
            rows={gpsStates.map((state) => [gpsLabels[state], report.fleet.telemetry![state]])} />}
      </CardContent></Card>
    </section>
    <Card><CardHeader><CardTitle>Unmeasured metrics</CardTitle></CardHeader><CardContent>
      <DataTable title="Unmeasured metrics" headings={['Metric', 'Result', 'Reason']}
        rows={unmeasuredReportMetrics.map(({ label, reason }) => [label, 'Not measured', reason])} />
    </CardContent></Card>
  </>;
}

export function ReportsPage() {
  const [period, setPeriod] = useState<ReportPeriod>('today');
  const reportQuery = useOperationalReport(period);
  const { showToast } = useToast();
  const report = reportQuery.isError ? undefined : reportQuery.data;
  const download = useMutation({
    mutationFn: ({ period, snapshotId, format }: { period: ReportPeriod; snapshotId: string; format: 'csv' | 'pdf' }) => {
      const path = `/admin/reports/export.${format}?${new URLSearchParams({ period, snapshotId })}`;
      return format === 'pdf' ? apiClient.downloadPdf(path) : apiClient.downloadCsv(path);
    },
    onSuccess: ({ file, filename }, { format }) => {
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename ?? `captain-campus-operations.${format}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Report ${format.toUpperCase()} downloaded.`, 'success');
    },
    onError: (error) => showToast(error.message, 'error'),
  });

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-2xl font-bold">Operational Reports</h2>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void reportQuery.refetch()} isLoading={reportQuery.isFetching}>Refresh</Button>
        <Button disabled={!report || download.isPending} isLoading={download.isPending && download.variables?.format === 'csv'} leftIcon={<Download size={16} />}
          onClick={() => report && download.mutate({ period, snapshotId: report.snapshotId, format: 'csv' })}>Export CSV</Button>
        <Button disabled={!report || download.isPending} isLoading={download.isPending && download.variables?.format === 'pdf'} leftIcon={<Download size={16} />}
          onClick={() => report && download.mutate({ period, snapshotId: report.snapshotId, format: 'pdf' })}>Download PDF</Button>
        <Button variant="outline" disabled={!report} leftIcon={<Printer size={16} />} onClick={() => window.print()}>Print / Save as PDF</Button>
      </div>
    </div>
    <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
      Reporting period
      <select value={period} onChange={(event) => setPeriod(event.target.value as ReportPeriod)}
        className="rounded-lg border border-slate-300 bg-white px-3 py-2 dark:bg-slate-900">
        {periods.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
    {reportQuery.isPending && <p role="status">Loading report…</p>}
    {reportQuery.isError && <p role="alert" className="text-rose-600">{reportQuery.error.message}</p>}
    {report && <>
      <ReportContent report={report} />
      {createPortal(<article className="print-report">
        <h1>Captain Campus</h1><p>K. Ramakrishnan College of Technology</p><h2>Campus Transit Operations Report</h2>
        <ReportContent report={report} print />
      </article>, document.body)}
    </>}
  </div>;
}
