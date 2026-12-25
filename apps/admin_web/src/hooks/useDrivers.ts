import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';
import type { Driver, ApiResponse, PaginatedResponse } from '@captain-campus/shared_types';
import { invalidateOperations } from './useOperationalReport';

const DRIVERS_KEY = ['drivers'];


export function useDrivers() {
  return useQuery({
    queryKey: DRIVERS_KEY,
    queryFn: async () => {
      const records: Driver[] = [];
      for (let page = 1; ; page++) {
        const { data } = await apiClient.get<ApiResponse<PaginatedResponse<Driver>>>(`/admin/drivers?pageSize=100&page=${page}`);
        if (!data || !Array.isArray(data.items) || data.page !== page) throw new Error('The driver registry is unavailable.');
        records.push(...data.items);
        if (!data.hasMore || data.items.length === 0) return records;
      }
    },
    staleTime: 30_000,
  });
}


export function useDriver(driverId: string) {
  return useQuery({
    queryKey: [...DRIVERS_KEY, driverId],
    queryFn: () => apiClient.get<ApiResponse<Driver>>(`/admin/drivers/${driverId}`).then((r) => r.data),
    enabled: !!driverId,
  });
}

export function useCreateDriver() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Driver>) => apiClient.post<ApiResponse<Driver>>('/admin/drivers', data),
    onSuccess: () => invalidateOperations(qc, DRIVERS_KEY),
  });
}

export function useUpdateDriver() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ driverId, data }: { driverId: string; data: Partial<Driver> }) =>
      apiClient.patch<ApiResponse<Driver>>(`/admin/drivers/${driverId}`, data),
    onSuccess: () => invalidateOperations(qc, DRIVERS_KEY),
  });
}

export function useDeactivateDriver() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (driverId: string) => apiClient.delete<ApiResponse<{ driverId: string }>>(`/admin/drivers/${driverId}`),
    onSuccess: () => invalidateOperations(qc, DRIVERS_KEY),
  });
}

export function useAssignDriver() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ driverId, busId }: { driverId: string; busId: string }) =>
      apiClient.patch<ApiResponse<Driver>>(`/admin/drivers/${driverId}/assign`, { busId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: DRIVERS_KEY });
      qc.invalidateQueries({ queryKey: ['buses'] });
    },
  });
}

export function useUnassignDriver() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (driverId: string) =>
      apiClient.patch<ApiResponse<Driver>>(`/admin/drivers/${driverId}/unassign`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: DRIVERS_KEY });
      qc.invalidateQueries({ queryKey: ['buses'] });
    },
  });
}
