import React, { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { FileSpreadsheet } from 'lucide-react';
import type { ApiResponse, PaginatedResponse, StudentDirectoryItem } from '@captain-campus/shared_types';
import { Card, CardContent } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { useToast } from '@/components/ui/Toast';
import { useRouteRegistry } from '@/hooks/useRoutes';
import { useStopRegistry } from '@/hooks/useStops';
import { apiClient } from '@/lib/api';

type Directory = PaginatedResponse<StudentDirectoryItem> & { registeredCount: number };
const subscription = { off: 'Off', no_device: 'No registered device', subscribed: 'Subscribed' };
const inputClass = 'rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:bg-slate-900';

export const StudentsPage: React.FC = () => {
  const { showToast } = useToast();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [routeId, setRoute] = useState('');
  const [stopId, setStop] = useState('');
  const [page, setPage] = useState(1);
  const routes = useRouteRegistry();
  const stops = useStopRegistry();
  const filter = new URLSearchParams();
  if (search.trim()) filter.set('search', search.trim());
  if (status) filter.set('status', status);
  if (routeId) filter.set('routeId', routeId);
  if (stopId) filter.set('stopId', stopId);
  const filterQuery = filter.toString();
  const directory = useQuery({
    queryKey: ['admin-students', filterQuery, page],
    queryFn: async () => {
      const query = new URLSearchParams(filterQuery);
      query.set('page', String(page));
      const response = await apiClient.get<ApiResponse<Directory>>(`/admin/students?${query}`);
      if (!response.data || !Array.isArray(response.data.items)) throw new Error('The student directory is unavailable.');
      return response.data;
    },
  });
  const download = useMutation({
    mutationFn: (format: 'csv' | 'xlsx') => {
      const path = `/admin/students/export.${format}?${filterQuery}`;
      return format === 'xlsx' ? apiClient.downloadXlsx(path) : apiClient.downloadCsv(path);
    },
    onSuccess: ({ file, filename }, format) => {
      const url = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = url;
      const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(new Date());
      link.download = filename ?? `captain-campus-students-${date}.${format}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`Student ${format.toUpperCase()} export downloaded.`, 'success');
    },
    onError: (error) => showToast(error.message, 'error'),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">Student Directory</h2>
          {directory.data && <p className="text-sm text-slate-500">{directory.data.registeredCount} registered students</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => download.mutate('csv')} isLoading={download.isPending && download.variables === 'csv'}
            disabled={!directory.data || directory.isError || download.isPending}>Export CSV</Button>
          <Button variant="outline" onClick={() => download.mutate('xlsx')} isLoading={download.isPending && download.variables === 'xlsx'}
            disabled={!directory.data || directory.isError || download.isPending} leftIcon={<FileSpreadsheet className="h-4 w-4" />}>
            Export XLSX
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="space-y-4 p-4">
          <div className="flex flex-wrap gap-2">
            <input type="search" aria-label="Search students" className={inputClass} placeholder="Name, roll number or email"
              maxLength={150} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} />
            <select aria-label="Account status" className={inputClass} value={status}
              onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
              <option value="">All account statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="suspended">Suspended</option>
            </select>
            <select aria-label="Preferred route" className={inputClass} value={routeId} disabled={!routes.data}
              onChange={(event) => { setRoute(event.target.value); setPage(1); }}>
              <option value="">All preferred routes</option>
              {routes.data?.map((route) => <option key={route.routeId} value={route.routeId}>{route.routeCode} · {route.routeName}</option>)}
            </select>
            <select aria-label="Preferred stop" className={inputClass} value={stopId} disabled={!stops.data}
              onChange={(event) => { setStop(event.target.value); setPage(1); }}>
              <option value="">All preferred stops</option>
              {stops.data?.map((stop) => <option key={stop.stopId} value={stop.stopId}>{stop.name}</option>)}
            </select>
          </div>
          {(routes.isError || stops.isError) && <p role="status" className="text-sm text-slate-500">Some filter choices are unavailable.</p>}
          {directory.isPending ? <p role="status">Loading students…</p>
            : directory.isError ? <div role="alert" className="space-y-2">
              <p>{directory.error.message}</p>
              <Button variant="outline" onClick={() => void directory.refetch()}>Retry</Button>
            </div>
            : directory.data.items.length === 0 ? <p>{filterQuery ? 'No students match these filters.' : 'No student profiles are registered yet.'}</p>
            : <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="text-slate-500">
                  {['Student', 'Roll number', 'Preferred boarding stop', 'Route', 'Push subscription', 'Status', 'Registered'].map((name) =>
                    <th scope="col" key={name} className="px-3 py-2">{name}</th>)}
                </tr></thead>
                <tbody>
                  {directory.data.items.map((student) => (
                    <tr key={student.id} className="border-t border-slate-200 dark:border-slate-800">
                      <td className="px-3 py-3 break-words"><div className="font-medium">{student.name ?? 'Name unavailable'}</div>
                        {student.email && <div className="text-slate-500">{student.email}</div>}</td>
                      <td className="px-3 py-3">{student.studentId ?? '—'}</td>
                      <td className="px-3 py-3">{student.preferredStopName ?? '—'}</td>
                      <td className="px-3 py-3">{[student.routeCode, student.routeName].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="px-3 py-3">{subscription[student.notificationStatus]}</td>
                      <td className="px-3 py-3"><Badge variant={student.status === 'active' ? 'success' : 'neutral'}>{student.status ?? 'Unknown'}</Badge></td>
                      <td className="px-3 py-3">{student.registeredAt && Number.isFinite(Date.parse(student.registeredAt)) ?
                        new Date(student.registeredAt).toLocaleDateString() : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>}
          {directory.data && (page > 1 || directory.data.hasMore) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="outline" disabled={page === 1} onClick={() => setPage((value) => value - 1)}>Previous</Button>
              <span className="text-sm">Page {page} · {directory.data.total} matching students</span>
              <Button variant="outline" disabled={!directory.data.hasMore} onClick={() => setPage((value) => value + 1)}>Next</Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};
