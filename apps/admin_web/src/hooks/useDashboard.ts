import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';
import type { Announcement, ApiResponse, AuditLog, FleetSnapshot, OperationalReport } from '@captain-campus/shared_types';

interface DashboardStats {
  fleet: FleetSnapshot;
  weeklyTrips: OperationalReport['byDate'];
  weeklyPeriod: OperationalReport['period'];
  activeDrivers: number;
  recentAuditLogs: Array<Pick<AuditLog, 'logId' | 'action' | 'timestamp'>>;
  recentAnnouncements: Array<Pick<Announcement, 'announcementId' | 'title' | 'severity'>>;
  generatedAt: string;
}

export function useDashboard() {
  return useQuery({
    queryKey: ['dashboard'],
    queryFn: async () => {
      const { data } = await apiClient.get<ApiResponse<DashboardStats>>('/admin/dashboard');
      if (!data?.fleet || !Array.isArray(data.weeklyTrips)) throw new Error('The operations snapshot is unavailable.');
      return data;
    },
    refetchInterval: 30_000,
    staleTime: 25_000,
  });
}
