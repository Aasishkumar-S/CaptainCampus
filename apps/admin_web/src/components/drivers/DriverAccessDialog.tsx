import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiResponse, Driver } from '@captain-campus/shared_types';
import { apiClient } from '@/lib/api';
import { useBuses } from '@/hooks/useBuses';
import { useAssignDriver, useUnassignDriver } from '@/hooks/useDrivers';
import { useDriverTracking, driverTrackingKey } from '@/hooks/useDriverTracking';
import { secondsUntilExpiry, trackingSourceLabel, trackingStatus } from '@/lib/driverTracking';
import { Button } from '@/components/ui/Button';
import { FormDialog } from '@/components/ui/FormDialog';
import { useToast } from '@/components/ui/Toast';
import QRCode from 'qrcode';

const field = 'mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm dark:border-slate-700 dark:bg-slate-800';
type Pairing = { code: string; expiresAt: number };

export function DriverAccessDialog({ driver, onClose }: { driver: Driver; onClose: () => void }) {
  const cache = useQueryClient();
  const buses = useBuses();
  const tracking = useDriverTracking(driver.driverId, true, true);
  const assign = useAssignDriver();
  const unassign = useUnassignDriver();
  const { showSuccess } = useToast();
  const [busId, setBusId] = useState(driver.currentBusId ?? '');
  const [email, setEmail] = useState(driver.email ?? '');
  const password = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<'revoke' | 'suspend' | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [qr, setQr] = useState('');
  const pairingSection = useRef<HTMLDivElement>(null);
  const [expired, setExpired] = useState(false);
  const [now, setNow] = useState(Date.now());
  const remaining = pairing ? secondsUntilExpiry(pairing.expiresAt, now) : 0;
  const status = tracking.data;
  const bus = buses.data?.find(item => item.busId === driver.currentBusId);
  const isActive = driver.status === 'active';
  const usable = tracking.isSuccess && !tracking.isError;
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (pairing && remaining === 0) { setExpired(true); setPairing(null); setQr(''); }
    if (status?.paired) { setExpired(false); setPairing(null); setQr(''); }
  }, [status?.paired, pairing, remaining]);
  useEffect(() => {
    let cancelled = false;
    setQr('');
    if (pairing) void QRCode.toDataURL(pairing.code, { errorCorrectionLevel: 'M', margin: 4, width: 220 })
      .then(value => { if (!cancelled) setQr(value); }).catch(() => { if (!cancelled) setQr(''); });
    return () => { cancelled = true; };
  }, [pairing]);
  useEffect(() => {
    if (qr) pairingSection.current?.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, [qr]);

  async function refresh() {
    await Promise.all([cache.invalidateQueries({ queryKey: ['drivers'] }), cache.invalidateQueries({ queryKey: ['buses'] }),
      cache.invalidateQueries({ queryKey: driverTrackingKey }), cache.invalidateQueries({ queryKey: ['trips'] }),
      cache.invalidateQueries({ queryKey: ['fleet-locations'] }), cache.invalidateQueries({ queryKey: ['dashboard'] })]);
  }
  async function perform(operation: () => Promise<void>, failure?: string) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError('');
    try { await operation(); }
    catch (err) { setError(failure ?? (err instanceof Error ? err.message : 'Operation failed.')); await refresh(); }
    finally { setBusy(false); locked.current = false; }
  }
  function createAccount(event: FormEvent) {
    event.preventDefault();
    const value = password.current?.value ?? '';
    if (password.current) password.current.value = '';
    void perform(async () => {
      await apiClient.post(`/admin/drivers/${driver.driverId}/account`, { email: email.trim(), password: value });
      await refresh(); showSuccess('Driver account created.');
    }, 'Account creation could not be confirmed. Refresh account status before retrying.');
  }
  function issuePairing() {
    setPairing(null); setQr(''); setExpired(false);
    void perform(async () => {
      const { data } = await apiClient.post<ApiResponse<Pairing>>(`/admin/drivers/${driver.driverId}/pairing`);
      if (!data?.code || !Number.isFinite(data.expiresAt) || data.expiresAt <= Date.now()) throw new Error('No valid pairing code was returned.');
      setNow(Date.now()); setPairing(data);
    });
  }
  function confirm() {
    if (!confirmation) return;
    const action = confirmation;
    setPairing(null); setQr(''); setExpired(false);
    void perform(async () => {
      await apiClient.post(`/admin/drivers/${driver.driverId}/${action}`);
      await refresh(); setConfirmation(null);
      showSuccess(action === 'suspend' ? 'Driver account suspended.' : 'Device authorization revoked.');
    }, action === 'suspend' ? 'Suspension could not be fully confirmed. Refresh status and retry if necessary.' : undefined);
  }
  return <FormDialog title={`Driver access - ${driver.name}`} busy={busy} onClose={onClose}>
    <div className="min-h-0 space-y-5 overflow-y-auto p-5 text-sm">
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-700 dark:bg-rose-950 dark:text-rose-200">{error}</p>}
      {tracking.isPending && <p role="status">Loading account and tracking status…</p>}
      {tracking.isError && <p role="alert">Tracking status unavailable. <Button variant="outline" onClick={() => void tracking.refetch()}>Retry</Button></p>}
      {status && !tracking.isError && <div className="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
        <p>Account: {status.accountCreated ? isActive ? 'Linked / driver active' : driver.status : 'Not created'}</p>
        <p>Device: {status.paired ? 'Paired' : 'Not paired'}</p>
        <p>Connectivity: {trackingStatus(status, now)}</p>
        <p>Last accepted GPS: {status.lastSeenAt === null ? 'Unavailable' : new Date(status.lastSeenAt).toLocaleString()}</p>
        <p>Current trip: {driver.currentTripId || 'No active trip'}</p>
        <p>Tracking source: {bus ? trackingSourceLabel(bus.trackingSource) : 'No assigned bus'}</p>
        {status.interruption && <p className="text-amber-700 dark:text-amber-300">Last tracking event: {status.interruption.replace(/_/g, ' ')}</p>}
      </div>}
      {usable && !status?.accountCreated && isActive && <form onSubmit={createAccount} className="space-y-3">
        <h3 className="font-semibold">Create driver account</h3>
        <label className="block">Driver email<input className={field} required type="email" maxLength={254} value={email} onChange={e => setEmail(e.target.value)} disabled={busy} /></label>
        <label className="block">Initial password<input className={field} ref={password} required type="password" minLength={12} maxLength={128} autoComplete="new-password" disabled={busy} /></label>
        <Button type="submit" disabled={busy}>Create account</Button>
      </form>}
      <form className="space-y-3" onSubmit={event => { event.preventDefault(); void perform(async () => {
        if (busId) await assign.mutateAsync({ driverId: driver.driverId, busId }); else await unassign.mutateAsync(driver.driverId);
        await refresh(); showSuccess('Bus assignment updated.');
      }); }}>
        <label className="block font-medium">Assigned bus<select className={field} value={busId} onChange={e => setBusId(e.target.value)} disabled={busy || !isActive || !!driver.currentTripId || buses.isPending || buses.isError}>
          <option value="">Unassigned</option>
          {(buses.data ?? []).filter(b => (b.status === 'active' && (!b.driverId || b.driverId === driver.driverId)) || b.busId === driver.currentBusId).map(b => <option key={b.busId} value={b.busId}>{b.busNumber}{b.driverId && b.driverId !== driver.driverId ? ' (assigned to another driver)' : ''}</option>)}
        </select></label>
        {buses.isError && <p role="alert">Bus registry unavailable.</p>}
        <Button type="submit" variant="outline" disabled={busy || !isActive || !!driver.currentTripId || buses.isPending || buses.isError || busId === (driver.currentBusId ?? '')}>Save assignment</Button>
      </form>
      {usable && status?.accountCreated && <div ref={pairingSection} className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
        <h3 className="font-semibold">Device pairing and security</h3>
        {isActive && !status.paired && <Button disabled={busy} onClick={issuePairing}>{pairing ? 'Replace pairing code' : 'Generate pairing code'}</Button>}
        {expired && !status.paired && <p role="status">Pairing code expired. Generate a new code.</p>}
        {pairing && remaining > 0 && !status.paired && <div data-testid="pairing-sensitive" className="grid gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-[auto_minmax(0,1fr)] dark:border-slate-700">
          {qr ? <img src={qr} className="mx-auto h-auto w-44 max-w-full bg-white" alt="Device pairing QR code" /> : <p>QR unavailable. Use the manual code.</p>}
          <div className="min-w-0 space-y-2">
            <p>Share only with the intended driver. A new code replaces the previous one.</p>
            <label className="block">Temporary manual code<input className={field} value={pairing.code} readOnly autoComplete="off" /></label>
            <p role="status">Expires in {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')} ({new Date(pairing.expiresAt).toLocaleTimeString()})</p>
          </div>
        </div>}
        <div className="flex flex-wrap gap-2">
          {isActive && <Button variant="outline" disabled={busy} onClick={() => setConfirmation('revoke')}>{status.paired ? 'Revoke paired device' : 'Revoke pairing code'}</Button>}
          <Button variant="outline" disabled={busy} onClick={() => setConfirmation('suspend')}>{isActive ? 'Suspend account' : 'Retry account suspension'}</Button>
          <Button variant="outline" disabled={busy || tracking.isFetching} onClick={() => void refresh()}>Refresh status</Button>
        </div>
        {confirmation && <div role="alert" className="space-y-2 rounded-lg border border-rose-300 p-3">
          <p>{confirmation === 'suspend' ? 'Suspend the driver account and revoke tracking authorization?' : 'Revoke the current device and pairing code? Tracking stops; the trip remains active.'}</p>
          <div className="flex gap-2"><Button disabled={busy} onClick={confirm}>Confirm {confirmation === 'suspend' ? 'suspension' : 'revocation'}</Button><Button variant="outline" disabled={busy} onClick={() => setConfirmation(null)}>Cancel</Button></div>
        </div>}
      </div>}
    </div>
  </FormDialog>;
}
