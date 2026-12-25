import { describe, expect, it } from 'vitest';
import type { TransitSettings, TransitSettingsMetadata } from '@captain-campus/shared_types';
import { decodeSettings } from '@/hooks/useTransitSettings';
import { settingsDraft, settingsPatch } from './settingsDraft';

const defaults: TransitSettings = {
  maxWalkingDistanceMeters: 800, maxWaitingMinutes: 15, staleGpsThresholdSeconds: 180,
  arrivalAlertMinutes: 5, simulationEnabled: false, campus: null,
};
const source: TransitSettingsMetadata = { storedFields: [], storedCampusStopId: null, simulationEnvironment: true };

describe('campus settings form contracts', () => {
  it('sends only changed fields and represents the persisted reload value', () => {
    const existing = settingsDraft(defaults, source);
    expect(settingsPatch({ ...existing, maxWalkingDistanceMeters: '1000' }, existing, false))
      .toEqual({ maxWalkingDistanceMeters: 1000 });
    const returned = decodeSettings({ success: true, timestamp: '2026-12-12T12:00:00.000Z', data: { ...defaults, maxWalkingDistanceMeters: 1000 },
      metadata: { ...source, storedFields: ['maxWalkingDistanceMeters'] } });
    expect(settingsDraft(returned.settings, returned.metadata).maxWalkingDistanceMeters).toBe('1000');
    expect(returned.metadata.storedFields).toEqual(['maxWalkingDistanceMeters']);
  });

  it('validates numeric input and excludes the fixed arrival policy from editable settings', () => {
    const existing = settingsDraft(defaults, source);
    expect(existing).not.toHaveProperty('arrivalAlertMinutes');
    expect(() => settingsPatch({ ...existing, maxWaitingMinutes: '0' }, existing, false)).toThrow('between 1 and 180');
    expect(() => settingsPatch({ ...existing, staleGpsThresholdSeconds: '1.5' }, existing, false)).toThrow();
    expect(settingsPatch({ ...existing, simulationEnabled: true }, existing, false)).toEqual({ simulationEnabled: true });
  });

  it('requires explicit confirmation and submits actual campus identifiers', () => {
    const existing = settingsDraft(defaults, { ...source, storedCampusStopId: 'campus-a' });
    const changed = { ...existing, campusId: 'campus-b' };
    expect(() => settingsPatch(changed, existing, false)).toThrow('Confirm');
    expect(settingsPatch(changed, existing, true)).toEqual({
      campus: { stopId: 'campus-b' }, expectedCampusStopId: 'campus-a', confirmCampusChange: true,
    });
  });
});
