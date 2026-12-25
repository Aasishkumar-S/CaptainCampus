import type * as FirebaseFirestore from 'firebase-admin/firestore';
import type { LiveLocation } from '@captain-campus/shared_types';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const provisionedDeviceMode = 'provisioned-v1';
export const gpsCredentialCollection = 'gpsDeviceCredentials';
export const mintDeviceToken = () => randomBytes(32).toString('base64url');
export const deviceTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export function matchesDeviceHash(token: string, expected: unknown): boolean {
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) return false;
  return timingSafeEqual(Buffer.from(deviceTokenHash(token), 'hex'), Buffer.from(expected, 'hex'));
}

export function deviceHeartbeat(device: FirebaseFirestore.DocumentSnapshot, locations: Record<string, LiveLocation>): number | null {
  const stored = device.get('lastSeenAt');
  const location = locations[device.get('assignedBusId')];
  const updatedAt = Date.parse(device.get('updatedAt') ?? '');
  const received = location?.serverTimestamp;
  if (device.get('status') === 'active' && location?.deviceId === device.id && typeof received === 'number' &&
      Number.isFinite(received) && (!Number.isFinite(updatedAt) || received >= updatedAt)) {
    return Math.max(typeof stored === 'number' ? stored : 0, received);
  }
  return typeof stored === 'number' ? stored : null;
}
