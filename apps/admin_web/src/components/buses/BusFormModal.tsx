import React, { useState, useEffect } from 'react';
import { Loader2, AlertCircle } from 'lucide-react';
import { FormDialog } from '@/components/ui/FormDialog';
import type { Bus, BusStatus } from '@captain-campus/shared_types';
import { useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/api';
import { useGpsDevices } from '@/hooks/useGpsDevices';
import { trackingSourceLabels, type TrackingSource } from '@/lib/driverTracking';
import { useCreateBus, useUpdateBus } from '@/hooks/useBuses';

export interface BusFormModalProps {
  isOpen: boolean;
  bus?: Bus | null;
  onClose: () => void;
  onSuccess: () => void;
}

export const BusFormModal: React.FC<BusFormModalProps> = ({
  isOpen,
  bus,
  onClose,
  onSuccess,
}) => {
  const isEdit = Boolean(bus);
  const createMutation = useCreateBus();
  const updateMutation = useUpdateBus();
  const cache = useQueryClient();
  const [source, setSource] = useState<TrackingSource | 'legacy'>('unconfigured');
  const [deviceId, setDeviceId] = useState('');
  const [savedId, setSavedId] = useState<string | null>(null);
  const [configuring, setConfiguring] = useState(false);
  const saving = useRef(false);
  const registry = useGpsDevices(isOpen && source === 'esp32');
  const availableDevices = (registry.data ?? []).filter(device => device.enabled && device.deviceType === 'esp32' &&
    (!device.assignedBusId || device.assignedBusId === (bus?.busId ?? savedId)) && (!bus?.gpsDeviceId || bus.gpsDeviceId === device.deviceId));

  const [busNumber, setBusNumber] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [capacity, setCapacity] = useState<number>(40);
  const [status, setStatus] = useState<BusStatus>('active');
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (bus) {
      setBusNumber(bus.busNumber || '');
      setRegistrationNumber(bus.registrationNumber || '');
      setCapacity(bus.capacity || 40);
      setStatus(bus.status || 'active');
      setMake(bus.make || '');
      setModel(bus.model || '');
      setYear(bus.year ? String(bus.year) : '');
    } else {
      setBusNumber('');
      setRegistrationNumber('');
      setCapacity(40);
      setStatus('active');
      setMake('');
      setModel('');
      setYear('');
    }
    setSource(bus ? bus.trackingSource ?? 'legacy' : 'unconfigured');
    setDeviceId(bus?.gpsDeviceId ?? '');
    setSavedId(null);
    setFormError(null);
  }, [bus, isOpen]);

  if (!isOpen) return null;

  const isLoading = configuring || createMutation.isPending || updateMutation.isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedBusNo = busNumber.trim();
    const trimmedRegNo = registrationNumber.trim().toUpperCase();

    if (!trimmedBusNo) {
      setFormError('Bus Number is required.');
      return;
    }
    if (!trimmedRegNo) {
      setFormError('Registration Number is required.');
      return;
    }
    if (!capacity || capacity < 1 || capacity > 100) {
      setFormError('Capacity must be between 1 and 100.');
      return;
    }

    const payload: Partial<Bus> = {
      busNumber: trimmedBusNo,
      registrationNumber: trimmedRegNo,
      capacity: Number(capacity),
      status,
      make: make.trim() || undefined,
      model: model.trim() || undefined,
      year: year ? parseInt(year, 10) : undefined,
    };

    const previous = bus ? bus.trackingSource ?? 'legacy' : 'unconfigured';
    const shouldConfigure = source !== 'legacy' && source !== previous;
    if (shouldConfigure && source === 'esp32' && !availableDevices.some(device => device.deviceId === deviceId)) {
      setFormError('Select an enabled registered ESP32 device.'); return;
    }
    let registeredId = bus?.busId ?? savedId;
    let detailsSaved = false;
    saving.current = true; setConfiguring(true);
    try {
      if (registeredId) await updateMutation.mutateAsync({ busId: registeredId, data: payload });
      else {
        const result = await createMutation.mutateAsync(payload);
        if (!result.data?.busId) throw new Error('Bus registration could not be confirmed. Check the registry before retrying.');
        registeredId = result.data.busId;
        setSavedId(registeredId);
      }
      detailsSaved = true;
      if (shouldConfigure && source === 'esp32' && registry.data?.find(device => device.deviceId === deviceId)?.assignedBusId !== registeredId) {
        await apiClient.patch(`/admin/gps-devices/${deviceId}`, { assignedBusId: registeredId });
      }
      if (shouldConfigure) await apiClient.patch(`/admin/buses/${registeredId}/tracking-source`, { trackingSource: source });
      await Promise.all([cache.invalidateQueries({ queryKey: ['buses'] }), cache.invalidateQueries({ queryKey: ['gps-devices'] })]);
      onSuccess(); onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'An error occurred while saving the bus.';
      setFormError(detailsSaved ? `Bus details were saved, but tracking configuration could not be confirmed. ${msg} Retry or reopen the saved bus.` : msg);
      await Promise.all([cache.invalidateQueries({ queryKey: ['buses'] }), cache.invalidateQueries({ queryKey: ['gps-devices'] })]);
    } finally { saving.current = false; setConfiguring(false); }
  };

  return (
    <FormDialog title={isEdit ? `Edit Bus ${bus?.busNumber}` : 'Add New Bus'} busy={isLoading} onClose={onClose}>
      <form onSubmit={handleSubmit} className="flex min-h-0 flex-col">
        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          {formError && (
            <div role="alert" className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900/60 flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}
          <label className="block text-xs font-semibold">Tracking source
            <select className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 dark:bg-slate-800" value={source}
              disabled={isLoading || !!bus?.currentTripId} onChange={e => setSource(e.target.value as TrackingSource | 'legacy')}>
              {bus && !bus.trackingSource && <option value="legacy">Legacy / not migrated</option>}
              {Object.entries(trackingSourceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {bus?.currentTripId && <p className="text-xs text-slate-500">End the active trip before changing the tracking source.</p>}
          {source === 'esp32' && <label className="block text-xs font-semibold">Registered ESP32 device
            <select className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 dark:bg-slate-800" value={deviceId} disabled={isLoading || !!bus?.currentTripId || bus?.trackingSource === 'esp32' || registry.isPending || registry.isError} onChange={e => setDeviceId(e.target.value)}>
              <option value="">Select an enabled device</option>
              {availableDevices.map(device => <option key={device.deviceId} value={device.deviceId}>{device.displayName}</option>)}
            </select>
            {registry.isError && <span role="alert">Device registry unavailable. Retry by reopening this form.</span>}
            {registry.isSuccess && availableDevices.length === 0 && <span>Register or assign an enabled ESP32 in GPS Devices first.</span>}
          </label>}
          {source === 'mobile_gps' && <p className="text-xs text-slate-500">A paired, authorized driver must start the trip and confirm GPS readiness.</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Bus Number <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="e.g. BUS-01"
                value={busNumber}
                onChange={(e) => setBusNumber(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Registration Plate <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="e.g. KA01AB1234"
                value={registrationNumber}
                onChange={(e) => setRegistrationNumber(e.target.value)}
                onBlur={() => setRegistrationNumber((prev) => prev.toUpperCase())}
                className="w-full px-3 py-2 text-sm uppercase rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Passenger Capacity <span className="text-rose-500">*</span>
              </label>
              <input
                type="number"
                min="1"
                max="100"
                required
                value={capacity}
                onChange={(e) => setCapacity(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as BusStatus)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="maintenance">Maintenance</option>
                <option value="decommissioned">Decommissioned</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Make
              </label>
              <input
                type="text"
                placeholder="e.g. Tata"
                value={make}
                onChange={(e) => setMake(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Model
              </label>
              <input
                type="text"
                placeholder="e.g. Starbus"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Year
              </label>
              <input
                type="number"
                placeholder="2023"
                value={year}
                onChange={(e) => setYear(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center justify-end gap-3 px-5 py-3 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            className="px-4 py-2 text-sm font-medium rounded-lg text-slate-700 dark:text-slate-300 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isLoading}
            className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium rounded-lg shadow-sm text-white bg-indigo-600 hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50"
          >
            {isLoading && <Loader2 className="w-4 h-4 mr-2 animate-spin text-current" />}
            {isEdit ? 'Save Changes' : 'Create Bus'}
          </button>
        </div>
      </form>
    </FormDialog>
  );
};
