import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';
import type { Trip, PaginatedResponse, ApiResponse } from '@captain-campus/shared_types';
import { reportsKey } from './useOperationalReport';

export interface TripFilters {
  status?: string;
  routeId?: string;
  busId?: string;
  driverId?: string;
  date?: string;
  search?: string;
  page?: number;
}

const TRIPS_KEY = ['trips'];

export function useTripPage(filters?: TripFilters) {
  const queryParams = new URLSearchParams();
  if (filters) {
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        queryParams.set(key, String(value));
      }
    });
  }
  const queryString = queryParams.toString();
  const path = queryString ? `/admin/trips?${queryString}` : '/admin/trips';

  return useQuery({
    queryKey: [...TRIPS_KEY, filters || {}],
    queryFn: async () => {
      const { data } = await apiClient.get<ApiResponse<PaginatedResponse<Trip>>>(path);
      if (!data || !Array.isArray(data.items)) throw new Error('The server did not return a trip list.');
      return data;
    },
    staleTime: 15_000,
  });
}

export function useTrips(filters?: TripFilters) {
  const query = useTripPage(filters);
  return { ...query, data: query.data?.items };
}

export function useTrip(tripId: string) {
  return useQuery({
    queryKey: [...TRIPS_KEY, tripId],
    queryFn: () => apiClient.get<ApiResponse<Trip>>(`/admin/trips/${tripId}`).then((r) => r.data),
    enabled: !!tripId,
  });
}

export function useCreateTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Trip>) => apiClient.post<ApiResponse<Trip>>('/admin/trips', data),
    onSuccess: () => Promise.all([
      qc.invalidateQueries({ queryKey: TRIPS_KEY }),
      qc.invalidateQueries({ queryKey: ['dashboard'] }),
      qc.invalidateQueries({ queryKey: reportsKey }),
    ]),
  });
}

export function useStartTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (tripId: string) => apiClient.patch<ApiResponse<Trip>>(`/admin/trips/${tripId}/start`),
    onSuccess: () => Promise.all([
      qc.invalidateQueries({ queryKey: TRIPS_KEY }),
      qc.invalidateQueries({ queryKey: ['buses'] }),
      qc.invalidateQueries({ queryKey: ['drivers'] }),
      qc.invalidateQueries({ queryKey: ['dashboard'] }),
      qc.invalidateQueries({ queryKey: reportsKey }),
    ]),
  });
}

export function useEndTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (tripId: string) => apiClient.patch<ApiResponse<Trip>>(`/admin/trips/${tripId}/end`),
    onSuccess: () => Promise.all([
      qc.invalidateQueries({ queryKey: TRIPS_KEY }),
      qc.invalidateQueries({ queryKey: ['buses'] }),
      qc.invalidateQueries({ queryKey: ['drivers'] }),
      qc.invalidateQueries({ queryKey: ['dashboard'] }),
      qc.invalidateQueries({ queryKey: reportsKey }),
    ]),
  });
}

export function useCancelTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, reason }: { tripId: string; reason?: string }) =>
      apiClient.patch<ApiResponse<Trip>>(`/admin/trips/${tripId}/cancel`, { reason }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TRIPS_KEY });
      qc.invalidateQueries({ queryKey: ['buses'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: reportsKey });
    },
  });
}

export function useDelayTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tripId, delayMinutes, reason }: { tripId: string; delayMinutes: number; reason?: string }) =>
      apiClient.patch<ApiResponse<Trip>>(`/admin/trips/${tripId}/delay`, { delayMinutes, reason }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: TRIPS_KEY });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: reportsKey });
    },
  });
}
