import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { useStops } from '@/hooks/useStops';
import { useSaveTransitSettings, useTransitSettings } from '@/hooks/useTransitSettings';
import { mapsAuthFailureEvent, mapsConfigured, mapsStatusText, type MapsStatus, verifyGoogleMaps } from '@/lib/googleMaps';
import { numericSettings, settingsDraft, settingsPatch, type SettingsDraft } from '@/lib/settingsDraft';

const inputClass = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:bg-slate-900';

export function SettingsPage() {
  const query = useTransitSettings();
  const save = useSaveTransitSettings();
  const stops = useStops();
  const { showToast } = useToast();
  const [editing, setEditing] = useState<{ original: SettingsDraft; values: SettingsDraft }>();
  const [confirmed, setConfirmed] = useState(false);
  const [formError, setFormError] = useState<string>();
  const saving = useRef(false);
  const [mapCheck, setMapCheck] = useState<MapsStatus>();
  const [checkingMaps, setCheckingMaps] = useState(false);
  const data = query.data;
  const saved = data ? settingsDraft(data.settings, data.metadata) : undefined;
  const original = editing?.original ?? saved;
  const values = editing?.values ?? saved;
  const dirty = values && original && JSON.stringify(values) !== JSON.stringify(original);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    const failed = () => setMapCheck('authentication');
    window.addEventListener(mapsAuthFailureEvent, failed);
    return () => window.removeEventListener(mapsAuthFailureEvent, failed);
  }, []);

  if (query.isPending) return <p role="status">Loading campus settings…</p>;
  if (!data || !saved || !original || !values) return <section className="space-y-3">
    <p role="alert">{query.error?.message ?? 'Campus settings are unavailable.'}</p>
    <Button onClick={() => void query.refetch()}>Retry</Button>
  </section>;

  const campusChanged = values.campusId !== original.campusId;
  const chosen = stops.data?.find((candidate) => candidate.stopId === values.campusId)
    ?? (data.settings.campus?.stopId === values.campusId ? data.settings.campus : undefined);

  function edit<K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) {
    setFormError(undefined);
    setEditing({ original: original!, values: { ...values!, [key]: value } });
    if (key === 'campusId') setConfirmed(false);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (saving.current || !dirty) return;
    setFormError(undefined);
    saving.current = true;
    try {
      const patch = settingsPatch(values!, original!, confirmed);
      if (!Object.keys(patch).length) return;
      await save.mutateAsync(patch);
      setEditing(undefined);
      setConfirmed(false);
      showToast('Campus settings saved.', 'success');
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Settings could not be saved.');
    } finally {
      saving.current = false;
    }
  }

  return <div className="space-y-5">
    <h2 className="text-2xl font-bold">Campus Settings</h2>
    {query.isError && <p role="alert" className="text-sm text-rose-600">Settings could not be refreshed. Retry before editing.</p>}
    <form className="space-y-5" onSubmit={submit}>
      <fieldset className="min-w-0 space-y-5" disabled={save.isPending || query.isError}>
        <Card><CardHeader><CardTitle>Transit thresholds</CardTitle></CardHeader><CardContent className="grid gap-4 sm:grid-cols-2">
          {numericSettings.map(({ key, label, min, max }) => <label key={key} className="text-sm font-medium">
            {label}
            <input className={inputClass} type="number" min={min} max={max} step={1}
              required value={values[key]} onChange={(e) => edit(key, e.target.value)} />
            <span className="block mt-1 font-normal text-slate-600 dark:text-slate-300">
              {data.metadata.storedFields.includes(key) ? 'Stored setting' : 'Backend default'}
            </span>
          </label>)}
          <p className="sm:col-span-2 text-sm text-slate-600 dark:text-slate-300">Automatic arrival reminders use a fixed five-minute ETA threshold. One reminder per student, trip and preferred boarding stop, when live GPS and route progress are reliable and the student has enabled alerts.</p>
        </CardContent></Card>

        <Card><CardHeader><CardTitle>Canonical KRCT stop</CardTitle></CardHeader><CardContent className="space-y-3">
          <p className="text-sm">The selected stop centers the student map and remains a valid route endpoint. Students cannot choose it as a boarding stop.</p>
          <label className="block text-sm font-medium">College stop
            <select className={inputClass} value={values.campusId} disabled={!stops.data || stops.isError}
              onChange={(event) => edit('campusId', event.target.value)}>
              <option value="">Unconfigured</option>
              {values.campusId && !stops.data?.some((stop) => stop.stopId === values.campusId) &&
                <option value={values.campusId}>{chosen?.name ?? 'Current campus record unavailable'}</option>}
              {stops.data?.map((stop) => <option key={stop.stopId} value={stop.stopId}>{stop.name}</option>)}
            </select>
          </label>
          {(stops.isPending || stops.isError) && <p role="status">{stops.isPending ? 'Loading registered stops…' : 'Registered stops could not be loaded.'}</p>}
          {chosen && <p className="text-sm">{chosen.name} · {chosen.latitude.toFixed(5)}, {chosen.longitude.toFixed(5)}</p>}
          {campusChanged && original.campusId && <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            <span>I confirm the change to the established campus stop and its effect on boarding eligibility and the map center.</span>
          </label>}
        </CardContent></Card>

        <Card><CardHeader><CardTitle>Simulation</CardTitle></CardHeader><CardContent>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={values.simulationEnabled} disabled={!data.metadata.simulationEnvironment}
              onChange={(event) => edit('simulationEnabled', event.target.checked)} />
            <span>Allow separately authenticated simulator telemetry in the isolated demo environment</span>
          </label>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Simulation requires the loopback demo environment and device authorization. Simulated locations always carry a label.</p>
        </CardContent></Card>

        <Card><CardHeader><CardTitle>Privacy policy and college support</CardTitle></CardHeader><CardContent className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm sm:col-span-2">Approved public privacy policy URL
            <input className={inputClass} type="url" maxLength={2048} value={values.privacyUrl}
              onChange={(e) => edit('privacyUrl', e.target.value)} />
          </label>
          <label className="text-sm">Official support email
            <input className={inputClass} type="email" maxLength={254} value={values.email} onChange={(e) => edit('email', e.target.value)} />
          </label>
          <label className="text-sm">Official support telephone
            <input className={inputClass} type="tel" maxLength={25} value={values.phone} onChange={(e) => edit('phone', e.target.value)} />
          </label>
          <p className="sm:col-span-2 text-sm text-slate-600 dark:text-slate-300">Only enter public details approved by the college. Blank fields appear as unavailable in the student app.</p>
        </CardContent></Card>
      </fieldset>
      {formError && <p role="alert" className="text-rose-600">{formError}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!dirty || query.isError || (campusChanged && !!original.campusId && !confirmed)}
          isLoading={save.isPending}>Save settings</Button>
        {dirty && <><Button type="button" variant="outline" disabled={save.isPending} onClick={() => {
          setEditing(undefined); setFormError(undefined); setConfirmed(false);
        }}>Discard changes</Button><span className="text-sm">Unsaved changes</span></>}
        {query.isError && <Button type="button" variant="outline" onClick={() => void query.refetch()}>Reload settings</Button>}
      </div>
    </form>
    <Card><CardHeader><CardTitle>Google Maps JavaScript</CardTitle></CardHeader><CardContent className="space-y-2">
      <p className="text-sm">{mapsConfigured ? 'Browser configuration is present.' : mapsStatusText.missing}</p>
      <Button variant="outline" isLoading={checkingMaps} onClick={async () => {
        setCheckingMaps(true);
        try { setMapCheck(await verifyGoogleMaps()); }
        finally { setCheckingMaps(false); }
      }}>Verify loader</Button>
      {mapCheck && <p role="status" className="text-sm">{mapsStatusText[mapCheck]}</p>}
    </CardContent></Card>
  </div>;
}
