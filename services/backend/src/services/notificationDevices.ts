import { createHash } from 'node:crypto';
import { COLLECTIONS } from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { AppError } from '../middleware/errorHandler';

export const installationCollection = 'notificationInstallations';
export const tokenCollection = 'notificationDeviceTokens';
export const tokenKey = (token: string) => createHash('sha256').update(token).digest('hex');
const installations = () => db.collection(installationCollection);
const tokens = () => db.collection(tokenCollection);

export async function registerNotificationDevice(uid: string, installationId: string, token: string) {
  const key = tokenKey(token);
  const install = installations().doc(installationId);
  const binding = tokens().doc(key);
  const student = db.collection(COLLECTIONS.USERS).doc(uid);
  await db.runTransaction(async (tx) => {
    const [current, owner, profile] = await tx.getAll(install, binding, student);
    if (profile.get('role') !== 'student' || ['inactive', 'suspended'].includes(profile.get('status'))) {
      throw new AppError('An active student profile is required.', 403, 'STUDENT_PROFILE_REQUIRED');
    }
    if (profile.get('notificationPreferences.pushConsent') !== true) {
      throw new AppError('Enable push notifications before registering this device.', 409, 'CONSENT_REQUIRED');
    }
    if (owner.exists && (owner.get('installationId') !== installationId || owner.get('userId') !== uid)) {
      throw new AppError('This device registration conflicts with an existing installation.', 409, 'DEVICE_TOKEN_CONFLICT');
    }
    const previousKey = current.get('key') as string | undefined;
    const prior = previousKey && previousKey !== key ? await tx.get(tokens().doc(previousKey)) : null;
    if (current.exists && current.get('userId') !== uid) {
      throw new AppError('This installation belongs to another account.', 409, 'DEVICE_OWNER_CONFLICT');
    }
    if (current.get('userId') === uid && previousKey === key && owner.exists) return;
    if (prior?.get('installationId') === installationId) tx.delete(prior.ref);
    tx.set(install, { userId: uid, key, token });
    tx.set(binding, { userId: uid, installationId });
  });
}

export async function removeNotificationDevice(uid: string, installationId: string, expectedKey?: string) {
  const install = installations().doc(installationId);
  await db.runTransaction(async (tx) => {
    const current = await tx.get(install);
    const key = current.get('key') as string | undefined;
    if (!key || current.get('userId') !== uid || (expectedKey && key !== expectedKey)) return;
    const binding = await tx.get(tokens().doc(key));
    tx.delete(install);
    if (binding.get('installationId') === installationId && binding.get('userId') === uid) tx.delete(binding.ref);
  });
}

export async function notificationDeviceOwners(): Promise<Set<string>> {
  const snapshot = await installations().select('userId').get();
  return new Set(snapshot.docs.map((doc) => doc.get('userId') as string));
}

export async function notificationDevicesFor(studentIds: Set<string>) {
  if (!studentIds.size) return [];
  const snapshot = await installations().get();
  return snapshot.docs.flatMap((doc) => {
    const { userId, key, token } = doc.data();
    return studentIds.has(userId) && typeof token === 'string'
      ? [{ installationId: doc.id, userId: userId as string, key: key as string, token }]
      : [];
  });
}
