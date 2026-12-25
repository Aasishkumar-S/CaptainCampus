import { db } from '../config/firebase';
import { pilotMember, staging } from '../config/pilot';
import { pilotOpen, validWindow, type PilotSnapshot } from './pilotControl';
import { installationCollection, tokenCollection, tokenKey } from './notificationDevices';

interface Target { userId: string; installationId: string; key: string; token: string }

// Pin the owner, the installation, AND the registered token digest. Rebinding or
// refresh invalidates the approval. Never accept an audience from the HTTP body.
export function pilotTarget(d: Target, env: NodeJS.ProcessEnv) {
  return env.PILOT_FCM_ENABLED === 'true' && !!d.userId && !!d.installationId && !!d.token &&
    d.userId === env.PILOT_STUDENT_UID && d.installationId === env.PILOT_INSTALLATION_ID &&
    d.key === env.PILOT_DEVICE_SHA256 && d.key === tokenKey(d.token);
}

export async function reservePilotPush(batch: Target[]) {
  if (!staging) return;
  const deny = () => new Error('Staging notification blocked');
  const d = batch[0];
  if (!pilotOpen() || batch.length !== 1 || !pilotTarget(d, process.env)) throw deny();
  await db.runTransaction(async tx => {
    const control = db.doc('stagingControl/pilot');
    const [lease, user, installation, binding] = await tx.getAll(control, db.collection('users').doc(d.userId),
      db.collection(installationCollection).doc(d.installationId), db.collection(tokenCollection).doc(d.key));
    const sample = lease.data() as PilotSnapshot | undefined;
    if (!sample || !validWindow(sample, Date.now()) || sample.permitPush !== true ||
        !Number.isSafeInteger(sample.pushes) || sample.pushes < 0 || sample.pushes >= 3 ||
        !pilotMember(d.userId, user.data(), user.get('email')) || user.get('role') !== 'student' ||
        user.get('notificationPreferences.pushConsent') !== true ||
        installation.get('userId') !== d.userId || installation.get('key') !== d.key ||
        installation.get('token') !== d.token || binding.get('installationId') !== d.installationId ||
        binding.get('userId') !== d.userId) throw deny();
    // Consume before sending. Ambiguous outcomes must not refund an attempt.
    tx.update(control, { pushes: sample.pushes + 1 });
  });
  if (!pilotOpen()) throw deny();
}
