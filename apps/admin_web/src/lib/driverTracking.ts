import type { Bus } from '@captain-campus/shared_types';

export type TrackingSource = NonNullable<Bus['trackingSource']>;
export const trackingSourceLabels: Record<TrackingSource, string> = {
  esp32: 'ESP32 hardware tracker', mobile_gps: 'Mobile GPS tracker', unconfigured: 'Not configured',
};
export function trackingSourceLabel(source?: TrackingSource) {
  return source ? trackingSourceLabels[source] : 'Legacy / not migrated';
}
export interface DriverTrackingStatus {
  driverId: string;
  accountCreated: boolean;
  paired: boolean;
  installationId: string | null;
  tracking: boolean;
  expiresAt: number | null;
  lastSeenAt: number | null;
  interruption: string | null;
}
export function trackingStatus(status: DriverTrackingStatus, now = Date.now()) {
  if (!status.accountCreated) return 'Account not created';
  if (status.interruption === 'end' || status.interruption === 'trip_ended') return 'Trip ended';
  if (status.interruption === 'trip_cancelled') return 'Trip cancelled';
  if (status.interruption) return 'Tracking interrupted';
  if (!status.paired) return 'Not paired';
  if (status.expiresAt !== null && status.expiresAt <= now) return 'Offline (tracking authorization expired)';
  if (!status.tracking || status.expiresAt === null) return 'Tracking unavailable';
  if (status.lastSeenAt === null) return 'Awaiting first GPS sample';
  return 'Tracking active';
}
export function secondsUntilExpiry(expiresAt: number, now = Date.now()) {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000));
}
