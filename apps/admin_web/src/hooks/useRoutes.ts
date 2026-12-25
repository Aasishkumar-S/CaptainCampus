import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';
import type { Route, RouteSummary, ApiResponse } from '@captain-campus/shared_types';
import { invalidateOperations } from './useOperationalReport';

const ROUTES_KEY = ['routes'];

export const routeDetailQuery = (routeId: string) => ({
  queryKey: [...ROUTES_KEY, routeId],
  queryFn: async () => {
    const response = await apiClient.get<ApiResponse<Route>>(`/routes/${encodeURIComponent(routeId)}`);
    if (!response.data || response.data.routeId !== routeId) throw new Error('The server did not return this route.');
    return response.data;
  },
  enabled: !!routeId,
});

export const routeSummaryQuery = {
    queryKey: ROUTES_KEY,
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<RouteSummary[]>>('/routes');
      if (!Array.isArray(response.data)) throw new Error('The server did not return a route list.');
      return response.data;
    },
    staleTime: 30_000,
};

export function useRoutes() {
  return useQuery(routeSummaryQuery);
}

export function useRouteRegistry() {
  return useQuery({
    ...routeSummaryQuery,
    queryKey: [...ROUTES_KEY, 'registry'],
    queryFn: async () => {
      const { data } = await apiClient.get<ApiResponse<RouteSummary[]>>('/admin/routes');
      if (!Array.isArray(data)) throw new Error('The route registry is unavailable.');
      return data;
    },
  });
}

export function useRoute(routeId: string) {
  return useQuery(routeDetailQuery(routeId));
}

export function useCreateRoute() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Route>) => apiClient.post<ApiResponse<Route>>('/admin/routes', data),
    onSuccess: () => invalidateOperations(qc, ROUTES_KEY),
  });
}

export function useUpdateRoute() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ routeId, data }: { routeId: string; data: Partial<Route> }) =>
      apiClient.patch<ApiResponse<Route>>(`/admin/routes/${encodeURIComponent(routeId)}`, data),
    onSuccess: (response, { routeId }) => {
      if (response.data) qc.setQueryData(routeDetailQuery(routeId).queryKey, response.data);
      return invalidateOperations(qc, ROUTES_KEY);
    },
  });
}

export function useDeactivateRoute() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (routeId: string) => apiClient.delete<ApiResponse<{ routeId: string }>>(`/admin/routes/${routeId}`),
    onSuccess: () => invalidateOperations(qc, ROUTES_KEY),
  });
}
