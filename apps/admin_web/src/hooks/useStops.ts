import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';
import type { Stop, ApiResponse } from '@captain-campus/shared_types';
import { invalidateOperations } from './useOperationalReport';

const STOPS_KEY = ['stops'];

export function useStops() {
  return useQuery({
    queryKey: STOPS_KEY,
    queryFn: async () => {
      const { data } = await apiClient.get<ApiResponse<Stop[]>>('/stops');
      if (!Array.isArray(data)) throw new Error('Registered stops are unavailable.');
      return data;
    },
    staleTime: 30_000,
  });
}

export function useStopRegistry() {
  return useQuery({
    queryKey: [...STOPS_KEY, 'registry'],
    queryFn: async () => {
      const { data } = await apiClient.get<ApiResponse<Stop[]>>('/admin/stops');
      if (!Array.isArray(data)) throw new Error('The stop registry is unavailable.');
      return data;
    },
    staleTime: 30_000,
  });
}

export function useStop(stopId: string) {
  return useQuery({
    queryKey: [...STOPS_KEY, stopId],
    queryFn: () => apiClient.get<ApiResponse<Stop>>(`/stops/${stopId}`).then((r) => r.data),
    enabled: !!stopId,
  });
}

export function useCreateStop() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Stop>) => apiClient.post<ApiResponse<Stop>>('/admin/stops', data),
    onSuccess: () => invalidateOperations(qc, STOPS_KEY),
  });
}

export function useUpdateStop() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ stopId, data }: { stopId: string; data: Partial<Stop> }) =>
      apiClient.patch<ApiResponse<Stop>>(`/admin/stops/${stopId}`, data),
    onSuccess: () => invalidateOperations(qc, STOPS_KEY, ['public-transit-settings'], ['admin-transit-settings']),
  });
}

export function useDeactivateStop() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (stopId: string) => apiClient.delete<ApiResponse<{ stopId: string }>>(`/admin/stops/${stopId}`),
    onSuccess: () => invalidateOperations(qc, STOPS_KEY),
  });
}
