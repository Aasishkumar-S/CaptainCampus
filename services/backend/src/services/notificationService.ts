import { reservePilotPush } from './pilotPush';
import { createHash, randomUUID } from 'node:crypto';
import { db, messaging } from '../config/firebase';
import { COLLECTIONS, NotificationType, User } from '@captain-campus/shared_types';
import { activeStudent, matchesTransitAudience } from '../utils/announcementAudience';
import { notificationDevicesFor, removeNotificationDevice } from './notificationDevices';

export interface SendPushParams {
  title: string;
  body: string;
  type: NotificationType;
  data?: Record<string, string>;
  relatedBusId?: string;
  relatedRouteId?: string;
  relatedStopId?: string;
  targetRouteIds?: string[];
  targetStopIds?: string[];
  announcementId?: string;
  retry?: boolean;
}

export const invalidTokenCodes = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);
export const retryableCodes = new Set(['messaging/server-unavailable', 'messaging/internal-error', 'messaging/quota-exceeded',
  'messaging/message-rate-exceeded', 'messaging/device-message-rate-exceeded']);
type Outcome = 'accepted' | 'retryable' | 'invalid' | 'failed' | 'uncertain' | 'ineligible';

export function pushAllowed(user: User, type: NotificationType): boolean {
  const options = user.notificationPreferences;
  if (options?.pushConsent !== true) return false;
  if (type === 'announcement') return options.announcements !== false;
  if (type === 'bus_approaching') return options.busApproaching !== false;
  if (type === 'bus_delayed') return options.delays !== false;
  if (type === 'bus_cancelled') return options.cancellations !== false;
  if (type === 'route_changed') return options.routeChanges !== false;
  return false;
}

function notificationKey(userId: string, announcementId: string): string {
  return createHash('sha256').update(userId).update('\0').update(announcementId).digest('hex');
}

export class NotificationService {
  static async sendCampusAlert(params: SendPushParams) {
    const { title, body, type, data, relatedRouteId, relatedBusId, relatedStopId, announcementId, retry } = params;
    const users = db.collection(COLLECTIONS.USERS).where('role', '==', 'student');
    const usersSnap = await (relatedRouteId ? users.where('preferredRouteId', '==', relatedRouteId) : users).get();
    const studentIds = new Set<string>();
    const optedIn = new Set<string>();
    for (const doc of usersSnap.docs) {
      const user = doc.data() as User;
      if (!activeStudent(user) || !matchesTransitAudience(user, params.targetRouteIds, params.targetStopIds)) continue;
      studentIds.add(doc.id);
      if (pushAllowed(user, type)) optedIn.add(doc.id);
    }

    if (!retry) {
      const now = new Date().toISOString();
      const ids = [...studentIds];
      for (let offset = 0; offset < ids.length; offset += 400) {
        const batch = db.batch();
        for (const userId of ids.slice(offset, offset + 400)) {
          const id = announcementId ? notificationKey(userId, announcementId) : randomUUID();
          batch.set(db.collection(COLLECTIONS.NOTIFICATIONS).doc(id), {
            notificationId: id, userId, type, title, message: body, data: data ?? {}, isRead: false, createdAt: now,
            ...(relatedBusId ? { relatedBusId } : {}),
            ...(relatedRouteId ? { relatedRouteId } : {}),
            ...(relatedStopId ? { relatedStopId } : {}),
            ...(announcementId ? { relatedAnnouncementId: announcementId } : {}),
          }, { merge: true });
        }
        await batch.commit();
      }
    }

    const results = announcementId ? db.collection('announcementDelivery').doc(announcementId).collection('recipients') : null;
    const recorded = new Map<string, Outcome>();
    if (retry && results) for (const entry of (await results.get()).docs) recorded.set(entry.id, entry.get('outcome') as Outcome);
    const candidates = await notificationDevicesFor(optedIn);
    const byKey = new Map(candidates.map((device) => [device.key, device]));
    const devices = [...byKey.values()].filter((device) => !retry || recorded.get(device.key) === 'retryable');
    const changes = new Map<string, Outcome>();
    if (retry) for (const [key, outcome] of recorded) {
      if (outcome === 'retryable' && !byKey.has(key)) changes.set(key, 'ineligible');
    }

    for (let offset = 0; offset < devices.length; offset += 400) {
      const batch = devices.slice(offset, offset + 400);
      try {
        await reservePilotPush(batch);
        const response = await messaging.sendEachForMulticast({
          notification: { title: 'Captain Campus', body: 'You have a campus update. Open the app to view it.' },
          android: { notification: { channelId: 'captain_campus_notifications' } },
          data: { type, ...(announcementId ? { announcementId } : {}) },
          tokens: batch.map((device) => device.token),
        });
        await Promise.all(batch.map(async (device, index) => {
          const result = response.responses[index];
          const code = result?.error?.code ?? '';
          if (result?.success) changes.set(device.key, 'accepted');
          else if (invalidTokenCodes.has(code)) {
            changes.set(device.key, 'invalid');
            await removeNotificationDevice(device.userId, device.installationId, device.key)
              .catch(() => console.warn('Could not remove an invalid notification registration'));
          } else if (result && retryableCodes.has(code)) changes.set(device.key, 'retryable');
          else changes.set(device.key, !result || code === 'messaging/unknown-error' ? 'uncertain' : 'failed');
        }));
      } catch {
        for (const device of batch) changes.set(device.key, 'uncertain');
      }
    }

    const entries = [...changes];
    if (results) for (let offset = 0; offset < entries.length; offset += 400) {
      const batch = db.batch();
      for (const [key, outcome] of entries.slice(offset, offset + 400)) batch.set(results.doc(key), { outcome });
      await batch.commit();
    }
    for (const [key, outcome] of entries) recorded.set(key, outcome);
    const outcomes = [...recorded.values()];
    const sentCount = outcomes.filter((outcome) => outcome === 'accepted').length;
    const retryableCount = outcomes.filter((outcome) => outcome === 'retryable').length;
    return { sentCount, failedCount: outcomes.length - sentCount, retryableCount };
  }

}
