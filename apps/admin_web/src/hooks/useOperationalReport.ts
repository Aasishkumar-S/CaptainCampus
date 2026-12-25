import { useQuery } from '@tanstack/react-query';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { ApiResponse, OperationalReport, ReportPeriod } from '@captain-campus/shared_types';
import { apiClient } from '@/lib/api';

export const reportsKey = ['operational-report'];

export function invalidateOperations(cache: QueryClient, ...related: QueryKey[]) {
  return Promise.all([...related, reportsKey, ['dashboard']].map((queryKey) => cache.invalidateQueries({ queryKey })));
}

export function useOperationalReport(period: ReportPeriod) {
  return useQuery({
    queryKey: [...reportsKey, period],
    queryFn: async () => {
      const { data } = await apiClient.get<ApiResponse<OperationalReport>>(`/admin/reports?period=${period}`);
      if (!data || data.period?.preset !== period || !Array.isArray(data.byDate)) {
        throw new Error('The server did not return the requested period.');
      }
      return data;
    },
    staleTime: 30_000,
  });
}
