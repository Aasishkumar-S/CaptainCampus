import { describe, expect, it } from 'vitest';
import { secondsUntilExpiry, trackingSourceLabel, trackingStatus, type DriverTrackingStatus } from './driverTracking';
const connected: DriverTrackingStatus = { driverId: 'synthetic', accountCreated: true, paired: true, installationId: 'synthetic-installation', tracking: true, expiresAt: 60_000, lastSeenAt: 10_000, interruption: null };
describe('driver tracking display state', () => {
  it('distinguishes active, waiting, expired and revoked tracking', () => {
    expect(trackingStatus(connected, 30_000)).toBe('Tracking active');
    expect(trackingStatus({ ...connected, lastSeenAt: null }, 30_000)).toBe('Awaiting first GPS sample');
    expect(trackingStatus(connected, 60_000)).toBe('Offline (tracking authorization expired)');
    expect(trackingStatus({ ...connected, tracking: false, expiresAt: null })).toBe('Tracking unavailable');
    expect(trackingStatus({ ...connected, interruption: 'trip_ended' })).toBe('Trip ended');
    expect(trackingStatus({ ...connected, interruption: 'trip_cancelled' })).toBe('Trip cancelled');
    expect(trackingStatus({ ...connected, paired: false, interruption: 'revoked' }, 30_000)).toBe('Tracking interrupted');
    expect(trackingStatus({ ...connected, accountCreated: false })).toBe('Account not created');
  });
  it('clamps countdown at expiry and preserves the legacy source label', () => {
    expect(secondsUntilExpiry(300_000, 0)).toBe(300);
    expect(secondsUntilExpiry(300_000, 299_999)).toBe(1);
    expect(secondsUntilExpiry(300_000, 300_000)).toBe(0);
    expect(secondsUntilExpiry(300_000, 300_010)).toBe(0);
    expect(trackingSourceLabel()).toBe('Legacy / not migrated');
    expect(trackingSourceLabel('mobile_gps')).toBe('Mobile GPS tracker');
  });
});
