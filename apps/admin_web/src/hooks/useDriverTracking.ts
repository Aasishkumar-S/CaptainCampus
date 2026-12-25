import { useQuery } from '@tanstack/react-query';
import type { ApiResponse } from '@captain-campus/shared_types';
import { apiClient } from '@/lib/api';
import type { DriverTrackingStatus } from '@/lib/driverTracking';

export const driverTrackingKey = ['driver-tracking'];
export function useDriverTracking(driverId: string, enabled = true, poll = false) {
  return useQuery({
    queryKey: [...driverTrackingKey, driverId],
    queryFn: async () => {
      const { data } = await apiClient.get<ApiResponse<DriverTrackingStatus>>(`/admin/drivers/${encodeURIComponent(driverId)}/tracking`);
      if (!data || data.driverId !== driverId || typeof data.paired !== 'boolean' || typeof data.accountCreated !== 'boolean') {
        throw new Error('Driver tracking status unavailable.');
      }
      return data;
    },
    enabled: enabled && !!driverId,
    staleTime: 15_000,
    refetchInterval: poll ? 15_000 : false,
  });
}
