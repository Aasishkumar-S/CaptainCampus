import { useQuery } from '@tanstack/react-query';
import type { ApiResponse, GpsDeviceType } from '@captain-campus/shared_types';
import { apiClient } from '@/lib/api';

export type DeviceDraft = {
  deviceId: string;
  displayName: string;
  deviceType: GpsDeviceType;
  assignedBusId: string | null;
  reportingIntervalSeconds: number | null;
  firmwareVersion: string;
  enabled: boolean;
};
export type Device = DeviceDraft & {
  connectivity: 'fresh' | 'stale' | 'unavailable' | 'disabled';
  lastSeenAt: number | null;
};
export const gpsDevicesKey = ['gps-devices'];
export function useGpsDevices(enabled = true) {
  return useQuery({ queryKey: gpsDevicesKey, enabled,
    queryFn: async () => {
      const { data } = await apiClient.get<ApiResponse<Device[]>>('/admin/gps-devices');
      if (!Array.isArray(data)) throw new Error('The server did not return the device list.');
      return data;
    }, staleTime: 15_000,
  });
}
