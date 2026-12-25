import { trackingSourceLabel } from '@/lib/driverTracking';

import React, { useState, useMemo } from 'react';
import {
  Search,
  Pencil,
  Ban,
  Bus as BusIcon,
  UserRoundPlus,
} from 'lucide-react';
import type { Bus } from '@captain-campus/shared_types';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDrivers, useAssignDriver } from '@/hooks/useDrivers';
import { useToast } from '@/components/ui/Toast';

export interface BusTableProps {
  buses: Bus[];
  isLoading: boolean;
  onEdit: (bus: Bus) => void;
  onDeactivate: (bus: Bus) => void;
}

export const BusTable: React.FC<BusTableProps> = ({
  buses,
  isLoading,
  onEdit,
  onDeactivate,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [assigningBusId, setAssigningBusId] = useState<string | null>(null);
  const [selectedDrivers, setSelectedDrivers] = useState<Record<string, string>>({});

  const { data: drivers = [] } = useDrivers();
  const assignMutation = useAssignDriver();
  const { showSuccess, showError } = useToast();

  const activeDrivers = drivers.filter((driver) => driver.status === 'active');

  const filteredBuses = useMemo(() => {
    if (!searchQuery.trim()) return buses;
    const q = searchQuery.toLowerCase().trim();

    return buses.filter(
      (bus) =>
        bus.busNumber.toLowerCase().includes(q) ||
        bus.registrationNumber.toLowerCase().includes(q) ||
        (bus.make && bus.make.toLowerCase().includes(q))
    );
  }, [buses, searchQuery]);

  const getStatusBadge = (status: Bus['status']) => {
    switch (status) {
      case 'active':
        return <Badge variant="success" withDot>Active</Badge>;
      case 'maintenance':
        return <Badge variant="warning" withDot>Maintenance</Badge>;
      case 'inactive':
        return <Badge variant="neutral" withDot>Inactive</Badge>;
      case 'decommissioned':
        return <Badge variant="danger" withDot>Decommissioned</Badge>;
      default:
        return <Badge variant="neutral">{status}</Badge>;
    }
  };

  const getAssignedDriver = (bus: Bus) =>
    drivers.find(
      (driver) =>
        driver.driverId === bus.driverId ||
        driver.currentBusId === bus.busId
    );

  const handleAssignDriver = async (bus: Bus) => {
    const driverId = selectedDrivers[bus.busId];

    if (!driverId) {
      showError('Please select a driver first.');
      return;
    }

    try {
      await assignMutation.mutateAsync({
        driverId,
        busId: bus.busId,
      });

      const driver = drivers.find((item) => item.driverId === driverId);
      showSuccess(
        `${driver?.name ?? 'Driver'} successfully assigned to ${bus.busNumber}.`
      );

      setAssigningBusId(null);
      setSelectedDrivers((prev) => ({
        ...prev,
        [bus.busId]: '',
      }));
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to assign driver.';
      showError(message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            placeholder="Search by bus no. or registration..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 shadow-sm"
          />
        </div>

        <div className="text-xs text-slate-500 dark:text-slate-400 self-center">
          Showing {filteredBuses.length} of {buses.length} buses
        </div>
      </div>

      <div className="bg-white dark:bg-slate-800/90 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-900/50 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-3.5 px-4 w-12 text-center">#</th>
                <th className="py-3.5 px-4">Bus No.</th>
                <th className="py-3.5 px-4">Registration</th>
                <th className="py-3.5 px-4">Capacity</th>
                <th className="py-3.5 px-4">Driver</th>
                <th className="py-3.5 px-4">Status</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {isLoading ? (
                Array.from({ length: 5 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    {Array.from({ length: 7 }).map((__, cell) => (
                      <td key={cell} className="py-4 px-4">
                        <Skeleton className="h-4 w-20" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : filteredBuses.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 px-4">
                    <EmptyState
                      icon={<BusIcon className="w-10 h-10 text-slate-400" />}
                      title={searchQuery ? 'No matching buses found' : 'No buses registered'}
                      description={
                        searchQuery
                          ? 'Try adjusting your search query or clear the filter.'
                          : 'Get started by adding your first shuttle bus to the fleet.'
                      }
                    />
                  </td>
                </tr>
              ) : (
                filteredBuses.map((bus, index) => {
                  const assignedDriver = getAssignedDriver(bus);
                  const isAssigning = assigningBusId === bus.busId;

                  return (
                    <tr
                      key={bus.busId}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-750/50 transition-colors text-slate-700 dark:text-slate-200"
                    >
                      <td className="py-4 px-4 text-center text-xs text-slate-400">
                        {index + 1}
                      </td>

                      <td className="py-4 px-4 font-semibold text-slate-900 dark:text-white">
                        <div className="flex items-center gap-2">
                          <div className="p-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400">
                            <BusIcon className="w-4 h-4" />
                          </div>
                          <span>{bus.busNumber}</span>
                        </div>
                      </td>

                      <td className="py-4 px-4 font-mono text-xs text-slate-600 dark:text-slate-300">
                        {bus.registrationNumber}
                      </td>

                      <td className="py-4 px-4 text-slate-600 dark:text-slate-300">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          {bus.capacity}
                        </span>{' '}
                        <span className="text-xs text-slate-400">seats</span>
                      </td>

                      <td className="py-4 px-4">
                        {assignedDriver ? (
                          <span className="text-sm font-medium text-slate-800 dark:text-slate-200">
                            {assignedDriver.name}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">Unassigned</span>
                        )}
                      </td>

                      <td className="py-4 px-4">
                        {getStatusBadge(bus.status)}
                        <div className="mt-1 text-xs text-slate-500">{trackingSourceLabel(bus.trackingSource)}</div>
                      </td>

                      <td className="py-4 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setAssigningBusId(isAssigning ? null : bus.busId);
                              setSelectedDrivers((prev) => ({
                                ...prev,
                                [bus.busId]: assignedDriver?.driverId ?? '',
                              }));
                            }}
                            disabled={bus.status !== 'active'}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 dark:text-slate-400 dark:hover:text-emerald-400 transition-colors disabled:opacity-40"
                            title="Assign Driver"
                          >
                            <UserRoundPlus className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onEdit(bus)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 dark:text-slate-400 dark:hover:text-indigo-400 transition-colors"
                            title="Edit Bus"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onDeactivate(bus)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 dark:text-slate-400 dark:hover:text-rose-400 transition-colors"
                            title="Deactivate Bus"
                          >
                            <Ban className="w-4 h-4" />
                          </button>
                        </div>

                        {isAssigning && (
                          <div className="mt-3 flex items-center justify-end gap-2">
                            <select
                              value={selectedDrivers[bus.busId] ?? ''}
                              onChange={(e) =>
                                setSelectedDrivers((prev) => ({
                                  ...prev,
                                  [bus.busId]: e.target.value,
                                }))
                              }
                              className="max-w-40 px-2 py-2 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                            >
                              <option value="">Select driver</option>
                              {activeDrivers.map((driver) => (
                                <option key={driver.driverId} value={driver.driverId}>
                                  {driver.name}
                                </option>
                              ))}
                            </select>

                            <button
                              type="button"
                              onClick={() => handleAssignDriver(bus)}
                              disabled={
                                assignMutation.isPending ||
                                !selectedDrivers[bus.busId]
                              }
                              className="px-3 py-2 text-xs font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                            >
                              {assignMutation.isPending ? 'Assigning...' : 'Assign'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
