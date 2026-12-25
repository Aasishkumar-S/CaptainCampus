import React, { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Announcement, AnnouncementSeverity, ApiResponse, PaginatedResponse } from '@captain-campus/shared_types';
import { Card, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useToast } from '@/components/ui/Toast';
import { useRoutes } from '@/hooks/useRoutes';
import { useOpenFromShortcut } from '@/hooks/useOpenFromShortcut';
import { useStops } from '@/hooks/useStops';
import { apiClient } from '@/lib/api';

const inputClass = 'block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:bg-slate-900';
const historyKey = ['admin-announcements'];
const deliveryLabels = {
  not_requested: 'Push not requested',
  deferred: 'Push deferred',
  pending: 'Push outcome pending',
  sent: 'Accepted by FCM',
  partial: 'Partially accepted by FCM',
  no_recipients: 'No opted-in devices',
  failed: 'Push failed or could not be confirmed',
};
type Draft = Pick<Announcement, 'title' | 'message' | 'severity' | 'affectedRouteIds' | 'affectedStopIds'>;

function deliveryLabel(item: Announcement) {
  return item.deliveryStatus ? deliveryLabels[item.deliveryStatus] : item.fcmSent ? 'Accepted by FCM' : 'Push status unavailable';
}

export const AnnouncementsPage: React.FC = () => {
  const { showToast } = useToast();
  const cache = useQueryClient();
  const routes = useRoutes();
  const stops = useStops();
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  useOpenFromShortcut(setFormOpen);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [severity, setSeverity] = useState<AnnouncementSeverity>('info');
  const [routeId, setRoute] = useState('');
  const [stopId, setStop] = useState('');
  const submission = useRef<{ payload: string; key: string } | null>(null);
  const sending = useRef(false);
  const history = useQuery({
    queryKey: [...historyKey, page],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<PaginatedResponse<Announcement>>>(`/admin/announcements?page=${page}`);
      if (!response.data || !Array.isArray(response.data.items)) throw new Error('Publication history is unavailable.');
      return response.data;
    },
    refetchInterval: (query) => query.state.data?.items.some((item) => item.deliveryStatus === 'pending') ? 10000 : false,
  });
  const publish = useMutation({
    mutationFn: async ({ draft, key }: { draft: Draft; key: string }) => {
      const response = await apiClient.post<ApiResponse<Announcement>>('/admin/announcements', draft, { 'Idempotency-Key': key });
      if (response.data?.status !== 'published') throw new Error('Publication could not be confirmed.');
      return response.data;
    },
    onSuccess: (item) => {
      showToast(`Announcement published. ${deliveryLabel(item)}.`, 'success');
      setFormOpen(false);
      setTitle('');
      setMessage('');
      setRoute('');
      setStop('');
      setSeverity('info');
      setPage(1);
      submission.current = null;
      void cache.invalidateQueries({ queryKey: historyKey });
    },
    onError: (error) => showToast(error.message, 'error'),
    onSettled: () => { sending.current = false; },
  });
  const retry = useMutation({
    mutationFn: async (id: string) => {
      const response = await apiClient.post<ApiResponse<Announcement>>(`/admin/announcements/${encodeURIComponent(id)}/retry-delivery`);
      if (!response.data) throw new Error('The delivery result is unavailable.');
      return response.data;
    },
    onSuccess: (item) => showToast(deliveryLabel(item), item.deliveryStatus === 'sent' ? 'success' : 'info'),
    onError: (error) => showToast(error.message, 'error'),
    onSettled: () => cache.invalidateQueries({ queryKey: historyKey }),
  });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (sending.current) return;
    const draft: Draft = {
      title: title.trim(), message: message.trim(), severity,
      affectedRouteIds: routeId ? [routeId] : [], affectedStopIds: stopId ? [stopId] : [],
    };
    if (draft.title.length < 3 || draft.title.length > 100 || draft.message.length < 5 || draft.message.length > 2000) {
      showToast('Enter a title of 3–100 characters and a message of 5–2,000 characters.', 'error');
      return;
    }
    const payload = JSON.stringify(draft);
    if (submission.current?.payload !== payload) submission.current = { payload, key: crypto.randomUUID() };
    sending.current = true;
    publish.mutate({ draft, key: submission.current.key });
  }

  const routeNames = new Map(routes.data?.map((route) => [route.routeId, `${route.routeCode} · ${route.routeName}`]));
  const stopNames = new Map(stops.data?.map((stop) => [stop.stopId, stop.name]));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl font-bold">Campus Announcements</h2>
        <Button disabled={publish.isPending} onClick={() => setFormOpen(!formOpen)}>{formOpen ? 'Close form' : 'New announcement'}</Button>
      </div>
      {formOpen && <Card><CardContent className="p-4">
        <form onSubmit={submit} className="space-y-4">
          <fieldset disabled={publish.isPending} className="space-y-4">
            <label className="block font-medium">Title
              <input required minLength={3} maxLength={100} className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="block font-medium">Message
              <textarea required minLength={5} maxLength={2000} rows={5} className={inputClass} value={message}
                onChange={(e) => setMessage(e.target.value)} />
            </label>
            <div className="grid gap-3 sm:grid-cols-3">
              <label>Severity<select className={inputClass} value={severity} onChange={(e) => setSeverity(e.target.value as AnnouncementSeverity)}>
                <option value="info">Info</option><option value="warning">Warning</option><option value="critical">Critical</option>
              </select></label>
              <label>Route<select className={inputClass} value={routeId} onChange={(e) => setRoute(e.target.value)} disabled={!routes.data}>
                <option value="">{routes.isError ? 'Routes unavailable' : 'Any preferred route'}</option>
                {routes.data?.map((route) => <option key={route.routeId} value={route.routeId}>{routeNames.get(route.routeId)}</option>)}
              </select></label>
              <label>Boarding stop<select className={inputClass} value={stopId} onChange={(e) => setStop(e.target.value)} disabled={!stops.data}>
                <option value="">{stops.isError ? 'Stops unavailable' : 'Any preferred stop'}</option>
                {stops.data?.map((stop) => <option key={stop.stopId} value={stop.stopId}>{stop.name}</option>)}
              </select></label>
            </div>
          </fieldset>
          <p className="text-sm text-slate-500">
            {!routeId && !stopId ? 'Audience: All students.' : 'Students must match every selected target.'}
            {' '}Bus targeting and scheduled push are unavailable.
          </p>
          <Button type="submit" isLoading={publish.isPending}>Publish announcement</Button>
        </form>
      </CardContent></Card>}
      <h3 className="text-lg font-semibold">Announcement history</h3>
      {history.isPending ? <p role="status">Loading announcement history…</p>
        : history.isError ? <div role="alert" className="space-y-2"><p>{history.error.message}</p>
          <Button variant="outline" onClick={() => void history.refetch()}>Retry</Button></div>
        : history.data.items.length === 0 ? <p>No announcements yet.</p>
        : history.data.items.map((item) => {
          const targets = [
            ...(item.affectedRouteIds ?? []).map((id) => routeNames.get(id) ?? 'Unavailable route'),
            ...(item.affectedStopIds ?? []).map((id) => stopNames.get(id) ?? 'Unavailable stop'),
            ...(item.affectedBusIds?.length ? ['Bus target (unsupported)'] : []),
          ];
          return <Card key={item.announcementId}><CardContent className="space-y-2 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="break-words font-semibold">{item.title}</h4>
              <Badge variant={item.severity === 'critical' ? 'danger' : item.severity === 'warning' ? 'warning' : 'info'}>{item.severity}</Badge>
              <Badge variant="neutral">{item.status}</Badge>
            </div>
            <p className="whitespace-pre-wrap break-words">{item.message}</p>
            <p className="text-sm text-slate-500">{new Date(item.createdAt).toLocaleString()} · {targets.join(' · ') || 'All students'}</p>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm">{deliveryLabel(item)}</span>
              {item.status === 'published' && (item.deliveryStatus === 'partial' || item.deliveryStatus === 'failed') && Boolean(item.retryableCount) &&
                <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(item.announcementId)}>Retry failed push</Button>}
            </div>
          </CardContent></Card>;
        })}
      {history.data && (page > 1 || history.data.hasMore) && (
        <div className="flex items-center justify-between gap-2">
          <Button variant="outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="text-sm">Page {page}</span>
          <Button variant="outline" disabled={!history.data.hasMore} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
};
