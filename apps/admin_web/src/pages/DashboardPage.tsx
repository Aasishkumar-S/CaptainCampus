import { useNavigate } from 'react-router-dom';
import { Activity, Bus, CalendarClock, MapPin, Radio, Route, Satellite, Users } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { StatCard } from '@/components/ui/StatCard';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { TripVolumeChart } from '@/components/ui/TripVolumeChart';
import { useDashboard } from '@/hooks/useDashboard';

const dateTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

export function DashboardPage() {
  const navigate = useNavigate();
  const dashboard = useDashboard();
  const data = dashboard.isError ? undefined : dashboard.data;
  const fleet = data?.fleet;
  const gps = fleet?.telemetry;

  return <div className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-indigo-950 p-5 text-white">
      <div>
        <h2 className="text-2xl font-bold">Campus Transit Operations</h2>
        {data && <p className="mt-1 text-sm text-indigo-200">Snapshot {dateTime.format(new Date(data.generatedAt))} IST</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void dashboard.refetch()} isLoading={dashboard.isFetching}>Refresh</Button>
        <Button variant="secondary" onClick={() => navigate('/live-map')} leftIcon={<Radio size={16} />}>Live map</Button>
      </div>
    </div>
    {dashboard.isPending && <p role="status">Loading campus operations…</p>}
    {dashboard.isError && <p role="alert" className="text-rose-600">{dashboard.error.message}</p>}
    {data && fleet && <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard title="Registered buses" value={fleet.registeredBuses} icon={<Bus size={20} />} />
        <StatCard title="Buses in service" value={fleet.availableBuses} icon={<Activity size={20} />} color="emerald" />
        <StatCard title="Trips in progress" value={fleet.activeTrips} icon={<CalendarClock size={20} />} />
        <StatCard title="Registered routes" value={fleet.registeredRoutes} icon={<Route size={20} />} />
        <StatCard title="Registered stops" value={fleet.registeredStops} icon={<MapPin size={20} />} />
        <StatCard title="Registered students" value={fleet.registeredStudents} icon={<Users size={20} />} />
        <StatCard title="Enabled GPS devices" value={fleet.enabledGpsDevices} icon={<Satellite size={20} />} />
        <StatCard title="Buses with fresh GPS" value={gps?.fresh ?? 'Unavailable'} icon={<Radio size={20} />} color="emerald" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="min-w-0 lg:col-span-2"><CardHeader>
          <CardTitle>Trips over the last seven days</CardTitle>
          <p className="text-sm text-slate-500">{data.weeklyPeriod.startDate} to {data.weeklyPeriod.endDate} · IST · By scheduled start date</p>
        </CardHeader><CardContent><TripVolumeChart days={data.weeklyTrips} /></CardContent></Card>
        <Card><CardHeader><CardTitle>Current operations</CardTitle></CardHeader><CardContent className="space-y-2 text-sm">
          <p>Active routes: {fleet.activeRoutes}</p>
          <p>Scheduled trips: {fleet.scheduledTrips}</p>
          <p>Delayed trips: {fleet.delayedTrips}</p>
          <p>Active drivers: {data.activeDrivers}</p>
          {gps ? <>
            <p>Stale GPS locations: {gps.stale}</p>
            <p>In-service buses on active trips without a location: {gps.unavailable}</p>
            {gps.simulated > 0 && <p>Simulated GPS locations: {gps.simulated}</p>}
          </> : <p>Telemetry service unavailable.</p>}
          <Button variant="outline" onClick={() => navigate('/reports')}>Open reports</Button>
        </CardContent></Card>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Card><CardHeader><CardTitle>Recent activity</CardTitle></CardHeader><CardContent>
          {data.recentAuditLogs.length === 0 ? <p>No recent actions recorded.</p> : <ul className="space-y-2">
            {data.recentAuditLogs.slice(0, 5).map((entry) => <li key={entry.logId} className="break-words text-sm">
              {entry.action.replace(/[_.]/g, ' ')} · {dateTime.format(new Date(entry.timestamp))}
            </li>)}
          </ul>}
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Recent announcements</CardTitle></CardHeader><CardContent>
          {data.recentAnnouncements.length === 0 ? <p>No published announcements.</p> : <ul className="space-y-2">
            {data.recentAnnouncements.map((entry) => <li key={entry.announcementId} className="break-words text-sm">
              <span className="font-medium">{entry.title}</span> · {entry.severity ?? 'Announcement'}
            </li>)}
          </ul>}
        </CardContent></Card>
      </div>
    </>}
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => navigate('/buses?new=1')}>Add bus</Button>
      <Button variant="outline" onClick={() => navigate('/trips?new=1')}>Schedule trip</Button>
      <Button variant="outline" onClick={() => navigate('/announcements?new=1')}>New announcement</Button>
    </div>
  </div>;
}
