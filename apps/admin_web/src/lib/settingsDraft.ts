import type { TransitSettings, TransitSettingsMetadata } from '@captain-campus/shared_types';
import type { SettingsPatch } from '@/hooks/useTransitSettings';

export const numericSettings = [
  { key: 'maxWalkingDistanceMeters', label: 'Walking radius (metres)', min: 1, max: 10000 },
  { key: 'maxWaitingMinutes', label: 'Maximum waiting window (minutes)', min: 1, max: 180 },
  { key: 'staleGpsThresholdSeconds', label: 'GPS staleness (seconds)', min: 1, max: 3600 },
] as const;

export type SettingsDraft = Record<typeof numericSettings[number]['key'], string> & {
  campusId: string;
  simulationEnabled: boolean;
  privacyUrl: string;
  email: string;
  phone: string;
};

export function settingsDraft(settings: TransitSettings, metadata: TransitSettingsMetadata): SettingsDraft {
  return {
    maxWalkingDistanceMeters: String(settings.maxWalkingDistanceMeters),
    maxWaitingMinutes: String(settings.maxWaitingMinutes),
    staleGpsThresholdSeconds: String(settings.staleGpsThresholdSeconds),
    campusId: metadata.storedCampusStopId ?? '',
    simulationEnabled: settings.simulationEnabled,
    privacyUrl: settings.support?.privacyUrl ?? '', email: settings.support?.email ?? '', phone: settings.support?.phone ?? '',
  };
}

function integer(input: string, min: number, max: number, label: string): number {
  const value = Number(input);
  if (!/^\d+$/.test(input.trim()) || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`);
  }
  return value;
}

export function settingsPatch(draft: SettingsDraft, original: SettingsDraft, confirmed: boolean): SettingsPatch {
  const patch: SettingsPatch = {};
  for (const { key, label, min, max } of numericSettings) {
    if (draft[key] === original[key]) continue;
    patch[key] = integer(draft[key], min, max, label);
  }
  if (draft.campusId !== original.campusId) {
    if (original.campusId && !confirmed) throw new Error('Confirm the change to the established campus stop.');
    patch.campus = draft.campusId ? { stopId: draft.campusId } : null;
    patch.expectedCampusStopId = original.campusId || null;
    if (original.campusId) patch.confirmCampusChange = true;
  }
  if (draft.simulationEnabled !== original.simulationEnabled) patch.simulationEnabled = draft.simulationEnabled;
  const contact = ['privacyUrl', 'email', 'phone'] as const;
  if (contact.some((name) => draft[name] !== original[name])) {
    patch.support = { privacyUrl: draft.privacyUrl.trim() || null, email: draft.email.trim() || null, phone: draft.phone.trim() || null };
  }
  return patch;
}
