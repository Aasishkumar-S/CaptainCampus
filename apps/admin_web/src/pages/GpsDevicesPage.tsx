import { Link } from 'react-router-dom';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ApiResponse, GpsDeviceType } from '@captain-campus/shared_types';
import { apiClient } from '@/lib/api';
import { useBuses } from '@/hooks/useBuses';
import { Button } from '@/components/ui/Button';
import { FormDialog } from '@/components/ui/FormDialog';
import { useToast } from '@/components/ui/Toast';

import { useGpsDevices, gpsDevicesKey as key, type DeviceDraft, type Device } from '@/hooks/useGpsDevices';
import { useDriverTracking, driverTrackingKey } from '@/hooks/useDriverTracking';
import { trackingSourceLabel, trackingStatus } from '@/lib/driverTracking';
import type { Bus } from '@captain-campus/shared_types';

const initial: DeviceDraft = {
  deviceId: '', displayName: '', deviceType: 'esp32', assignedBusId: null,
  reportingIntervalSeconds: 10, firmwareVersion: '', enabled: true,
};
const statusLabel = { fresh: 'Fresh', stale: 'Stale', unavailable: 'No telemetry', disabled: 'Disabled' };
const field = 'w-full rounded-lg border border-slate-300 bg-white p-2 dark:border-slate-700 dark:bg-slate-800';

export function GpsDevicesPage() {
  const cache = useQueryClient();
  const { showSuccess } = useToast();
  const devices = useGpsDevices();
  const buses = useBuses();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const [draft, setDraft] = useState<DeviceDraft | null>(null);
  const [editing, setEditing] = useState(false);
  const [formError, setFormError] = useState('');
  const [provisioned, setProvisioned] = useState<{ deviceId: string; provisioningToken: string } | null>(null);
  const [search, setSearch] = useState('');
  const submitting = useRef(false);
  const mutation = useMutation({
    mutationFn: async ({ value, isEdit }: { value: DeviceDraft; isEdit: boolean }) => {
      const { deviceId, reportingIntervalSeconds, ...metadata } = value;
      const fields = { ...metadata, ...(reportingIntervalSeconds != null ? { reportingIntervalSeconds } : {}) };
      if (isEdit) {
        await apiClient.patch('/admin/gps-devices/' + encodeURIComponent(deviceId), fields);
        return null;
      }
      const { data } = await apiClient.post<ApiResponse<{ deviceId: string; provisioningToken: string }>>(
        '/admin/gps-devices', { ...fields, deviceId },
      );
      if (!data?.provisioningToken) throw new Error('The server did not return a provisioning credential.');
      return data;
    },
    onSuccess: async () => {
      await Promise.all([cache.invalidateQueries({ queryKey: key }), cache.invalidateQueries({ queryKey: ['buses'] })]);
    },
  });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || submitting.current) return;
    submitting.current = true;
    setFormError('');
    try {
      const token = await mutation.mutateAsync({ value: draft, isEdit: editing });
      setDraft(null);
      if (token) setProvisioned(token);
      showSuccess(editing ? 'Device updated.' : 'Device registered.');
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Device save failed.');
    } finally {
      submitting.current = false;
    }
  };

  const start = (device?: Device) => {
    setFormError('');
    setEditing(!!device);
    if (device) {
      const { connectivity: _connectivity, lastSeenAt: _lastSeenAt, ...values } = device;
      setDraft(values);
    } else {
      setDraft({ ...initial });
    }
  };
  const busNames = new Map((buses.data ?? []).map((bus) => [bus.busId, bus.busNumber]));
  const visible = (devices.data ?? []).filter((device) =>
    [device.deviceId, device.displayName, busNames.get(device.assignedBusId ?? '') ?? '']
      .some((value) => value.toLowerCase().includes(search.toLowerCase())));

  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold">GPS Devices</h1>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => { void devices.refetch(); void cache.invalidateQueries({ queryKey: driverTrackingKey }); void buses.refetch(); }} disabled={devices.isFetching}>Poll Heartbeats</Button>
        <Button onClick={() => start()}>Register Device</Button>
      </div>
    </div>
    <p className="text-sm text-slate-600 dark:text-slate-300">Poll Heartbeats refreshes the last accepted telemetry. It does not contact devices.</p>
    <label className="block max-w-sm">Search devices
      <input className={field} value={search} onChange={(event) => setSearch(event.target.value)} />
    </label>
    {devices.isPending && <p role="status">Loading registered devices…</p>}
    {devices.error && <p role="alert" className="text-rose-600">{devices.error.message}</p>}
    {buses.error && <p role="alert" className="text-rose-600">Bus assignments could not be loaded. {buses.error.message}</p>}
    {devices.isSuccess && !visible.length && <p>{search ? 'No devices match the search.' : 'No GPS devices are registered.'}</p>}
    <ul className="grid gap-3 md:grid-cols-2">{visible.map((device) => (
      <li key={device.deviceId} className="space-y-2 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="break-all text-lg font-semibold">{device.displayName}</h2>
          <span>{statusLabel[device.connectivity]}</span>
        </div>
        <p className="break-all text-sm">{device.deviceId} · {device.deviceType}</p>
        <p>{device.assignedBusId ? busNames.get(device.assignedBusId) ?? 'Assigned bus unavailable' : 'Unassigned'}</p>
        {device.assignedBusId && <p>Source: {trackingSourceLabel(buses.data?.find(bus => bus.busId === device.assignedBusId)?.trackingSource)}<br />Current trip: {buses.data?.find(bus => bus.busId === device.assignedBusId)?.currentTripId || 'No active trip'}</p>}
        <p>Last accepted: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : 'Unavailable'}</p>
        <p>Firmware: {device.firmwareVersion || 'Unavailable'} · Reporting: {device.reportingIntervalSeconds ?? 'Unavailable'}{device.reportingIntervalSeconds ? ' s' : ''}</p>
        <Button variant="outline" onClick={() => start(device)}>Edit device</Button>
      </li>
    ))}</ul>
    <h2 className="text-lg font-semibold">Mobile GPS trackers</h2>
    {buses.isSuccess && !(buses.data ?? []).some(bus => bus.trackingSource === 'mobile_gps') && <p>No buses configured for mobile tracking.</p>}
    <ul className="grid gap-3 md:grid-cols-2">{(buses.data ?? []).filter(bus => bus.trackingSource === 'mobile_gps' && bus.busNumber.toLowerCase().includes(search.toLowerCase())).map(bus => <MobileTracker key={bus.busId} bus={bus} now={now} />)}</ul>
    {draft && <FormDialog title={editing ? 'Edit GPS Device' : 'Register GPS Device'} busy={mutation.isPending} onClose={() => setDraft(null)}>
      <form className="flex min-h-0 flex-col" onSubmit={save}>
        <div className="min-h-0 space-y-3 overflow-y-auto p-5">
          {formError && <p role="alert" className="text-rose-600">{formError}</p>}
          <label className="block">Device ID<input className={field} required pattern="[A-Za-z0-9_-]+" maxLength={256} disabled={editing}
            value={draft.deviceId} onChange={(event) => setDraft({ ...draft, deviceId: event.target.value })}/></label>
          <label className="block">Display name<input className={field} required maxLength={100}
            value={draft.displayName} onChange={(event) => setDraft({ ...draft, displayName: event.target.value })}/></label>
          <label className="block">Device type<select className={field} value={draft.deviceType}
            onChange={(event) => setDraft({ ...draft, deviceType: event.target.value as GpsDeviceType })}>
            <option value="esp32">ESP32</option><option value="dedicated_tracker">Dedicated tracker</option>
            <option value="android_phone">Android phone</option><option value="simulator">Simulator</option>
          </select></label>
          <label className="block">Assigned bus<select className={field} value={draft.assignedBusId ?? ''}
            onChange={(event) => setDraft({ ...draft, assignedBusId: event.target.value || null })}>
            <option value="">Unassigned</option>
            {draft.assignedBusId && !busNames.has(draft.assignedBusId) && <option value={draft.assignedBusId}>Unavailable bus</option>}
            {(buses.data ?? []).map((bus) => <option key={bus.busId} value={bus.busId}>{bus.busNumber}</option>)}
          </select></label>
          <label className="block">Firmware version<input className={field} maxLength={80} value={draft.firmwareVersion}
            onChange={(event) => setDraft({ ...draft, firmwareVersion: event.target.value })}/></label>
          <label className="block">Reporting interval (seconds)<input className={field} min={1} max={3600} required={!editing} type="number"
            value={draft.reportingIntervalSeconds ?? ''} onChange={(event) => setDraft({
              ...draft, reportingIntervalSeconds: event.target.value === '' ? null : event.target.valueAsNumber,
            })}/></label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={draft.enabled}
            onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}/>Enabled</label>
        </div>
        <div className="flex justify-end border-t border-slate-200 p-3 dark:border-slate-700">
          <Button type="submit" disabled={mutation.isPending}>{editing ? 'Save changes' : 'Register'}</Button>
        </div>
      </form>
    </FormDialog>}
    {provisioned && <FormDialog title="One-time device credential" onClose={() => { mutation.reset(); setProvisioned(null); }}>
      <div className="space-y-3 overflow-y-auto p-5">
        <p>Enter the credential directly on the device or store it in an approved secret manager. It will not be shown again.</p>
        <input className={field} aria-label="One-time device credential" readOnly autoComplete="off"
          value={provisioned.provisioningToken} onFocus={(event) => event.currentTarget.select()} />
        <Button variant="outline" onClick={() => { mutation.reset(); setProvisioned(null); }}>Done</Button>
      </div>
    </FormDialog>}
  </section>;
}

function MobileTracker({ bus, now }: { bus: Bus; now: number }) {
  const tracking = useDriverTracking(bus.driverId ?? '', !!bus.driverId);
  const status = tracking.data;
  return <li className="space-y-2 rounded-xl border border-slate-200 p-4 dark:border-slate-700">
    <h3 className="font-semibold">{bus.busNumber}</h3>
    <p>Mobile GPS tracker - {bus.currentTripId ? `Trip ${bus.currentTripId}` : 'No active trip'}</p>
    {!bus.driverId ? <p>No assigned driver</p> : tracking.isPending ? <p role="status">Loading device status?</p> : tracking.isError || !status ? <p role="alert">Tracking status unavailable</p> : <>
      <p>{status.paired ? 'Paired device' : 'Not paired'} - {trackingStatus(status, now)}</p>
      <p>Last accepted GPS: {status.lastSeenAt === null ? 'Unavailable' : new Date(status.lastSeenAt).toLocaleString()}</p>
      {status.interruption && <p>Last tracking event: {status.interruption.replace(/_/g, ' ')}</p>}
    </>}
    <Link className="text-sm font-medium text-indigo-600 dark:text-indigo-300" to="/drivers">Manage driver access</Link>
  </li>;
}
