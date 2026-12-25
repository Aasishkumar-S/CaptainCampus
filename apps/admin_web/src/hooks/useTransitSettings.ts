import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiResponse, PublicTransitSettings, TransitSettings, TransitSettingsMetadata } from '@captain-campus/shared_types';
import { apiClient } from '@/lib/api';
import { reportsKey } from './useOperationalReport';

const key = ['admin-transit-settings'];
const publicKey = ['public-transit-settings'];
export type SettingsPatch = Partial<Omit<TransitSettings, 'campus'>> & {
  campus?: { stopId: string } | null;
  confirmCampusChange?: boolean;
  expectedCampusStopId?: string | null;
};
type SettingsResponse = ApiResponse<TransitSettings> & { metadata?: TransitSettingsMetadata };

export function decodeSettings(response: SettingsResponse) {
  const settings = response.data;
  if (!settings || !response.metadata || !Array.isArray(response.metadata.storedFields) ||
    !Number.isInteger(settings.maxWalkingDistanceMeters) || !Number.isInteger(settings.maxWaitingMinutes) ||
    !Number.isInteger(settings.staleGpsThresholdSeconds)) throw new Error('The settings response is unavailable.');
  return { settings, metadata: response.metadata };
}

export function useTransitSettings() {
  return useQuery({
    queryKey: key,
    queryFn: async () => decodeSettings(await apiClient.get<SettingsResponse>('/admin/settings')),
    refetchOnMount: 'always',
  });
}

export function useCampusSettings() {
  return useQuery({
    queryKey: publicKey,
    queryFn: async () => {
      const { data } = await apiClient.get<ApiResponse<PublicTransitSettings>>('/settings/public');
      if (!data) throw new Error('Campus settings are unavailable.');
      return data;
    },
  });
}

export function useSaveTransitSettings() {
  const cache = useQueryClient();
  return useMutation({
    mutationFn: async (patch: SettingsPatch) =>
      decodeSettings(await apiClient.patch<SettingsResponse>('/admin/settings', patch)),
    onSuccess: (response) => {
      cache.setQueryData(key, response);
      void cache.invalidateQueries({ queryKey: publicKey });
      void cache.invalidateQueries({ queryKey: ['dashboard'] });
      void cache.invalidateQueries({ queryKey: ['fleet-locations'] });
      void cache.invalidateQueries({ queryKey: ['gps-devices'] });
      void cache.invalidateQueries({ queryKey: reportsKey });
    },
  });
}
