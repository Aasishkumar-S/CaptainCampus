import { Router } from 'express';
import { z } from 'zod';
import { Announcement, ARRIVAL_REMINDER_MINUTES, COLLECTIONS, User } from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { verifyFirebaseToken } from '../middleware/auth';
import { requireStudent } from '../middleware/rbac';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { registerNotificationDevice, removeNotificationDevice } from '../services/notificationDevices';
import { activeStudent, publishedAnnouncement, visibleAnnouncement } from '../utils/announcementAudience';
import { successResponse } from '../utils/responseHelpers';
import { documentId } from './boarding';
import { getTransitSettings } from './settings';

const router = Router();
router.use(verifyFirebaseToken, requireStudent, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const user = (uid: string) => db.collection(COLLECTIONS.USERS).doc(uid);
const receipts = (uid: string) => db.collection('notificationReadStates').doc(uid).collection('items');
const announcements = () => db.collection(COLLECTIONS.ANNOUNCEMENTS);
const notifications = () => db.collection(COLLECTIONS.NOTIFICATIONS);
const readState = z.object({ read: z.literal(true) }).strict();

async function studentProfile(uid: string): Promise<User> {
  const profile = (await user(uid).get()).data() as User | undefined;
  if (!activeStudent(profile)) throw new AppError('An active student profile is required.', 403, 'STUDENT_PROFILE_REQUIRED');
  return profile;
}

async function inbox(uid: string) {
  const [profile, published, assigned, states] = await Promise.all([
    studentProfile(uid),
    announcements().where('status', '==', 'published').get(),
    notifications().where('userId', '==', uid).get(),
    receipts(uid).get(),
  ]);
  const readIds = new Set(states.docs.map((doc) => doc.id));
  const now = Date.now();
  const legacyRead = new Set(assigned.docs.filter((doc) => doc.get('isRead') === true)
    .map((doc) => doc.get('relatedAnnouncementId') ?? doc.get('data.announcementId')));
  const announcementItems = published.docs.flatMap((doc) => {
    const item = doc.data() as Announcement;
    if (!publishedAnnouncement(item, now) || !visibleAnnouncement(item, profile)) return [];
    return [{
      id: doc.id, title: item.title, message: item.message, type: 'announcement', severity: item.severity,
      createdAt: item.publishAt ?? item.createdAt, isRead: readIds.has(doc.id) || legacyRead.has(doc.id),
      routeIds: item.affectedRouteIds ?? [], stopIds: item.affectedStopIds ?? [],
    }];
  });
  const assignedItems = assigned.docs.flatMap((doc) => {
    const item = doc.data();
    if (item.type === 'announcement' || typeof item.title !== 'string' || typeof item.message !== 'string') return [];
    return [{
      id: doc.id, title: item.title as string, message: item.message as string, type: item.type as string, severity: null,
      createdAt: item.createdAt as string, isRead: readIds.has(doc.id) || item.isRead === true,
      routeIds: typeof item.relatedRouteId === 'string' ? [item.relatedRouteId] : [],
      stopIds: typeof item.relatedStopId === 'string' ? [item.relatedStopId] : [],
    }];
  });
  return [...announcementItems, ...assignedItems].sort((a, b) =>
    (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.id.localeCompare(b.id));
}

async function names(collection: string, ids: string[], field: string) {
  const keys = [...new Set(ids)];
  const result = new Map<string, string>();
  for (let i = 0; i < keys.length; i += 200) {
    const refs = keys.slice(i, i + 200).map((id) => db.collection(collection).doc(id));
    for (const record of await db.getAll(...refs)) {
      const name = record.get(field);
      if (typeof name === 'string' && name) result.set(record.id, name);
    }
  }
  return result;
}

router.get('/notifications', asyncHandler(async (req, res) => {
  const rows = await inbox(req.user!.uid);
  const [routes, stops] = await Promise.all([
    names(COLLECTIONS.ROUTES, rows.flatMap((row) => row.routeIds), 'routeName'),
    names(COLLECTIONS.STOPS, rows.flatMap((row) => row.stopIds), 'name'),
  ]);
  res.json(successResponse({
    unreadCount: rows.filter((item) => !item.isRead).length,
    items: rows.map(({ routeIds, stopIds, ...item }) => ({
      ...item,
      routeNames: routeIds.flatMap((id) => routes.get(id) ?? []),
      stopNames: stopIds.flatMap((id) => stops.get(id) ?? []),
    })),
  }));
}));

router.post('/notifications/read-all', asyncHandler(async (req, res) => {
  const uid = req.user!.uid;
  const unread = (await inbox(uid)).filter((item) => !item.isRead);
  for (let i = 0; i < unread.length; i += 400) {
    const batch = db.batch();
    for (const item of unread.slice(i, i + 400)) batch.set(receipts(uid).doc(item.id), { read: true });
    await batch.commit();
  }
  res.json(successResponse({ marked: unread.length }));
}));

router.patch('/notifications/:id', asyncHandler(async (req, res) => {
  const uid = req.user!.uid;
  const id = documentId.parse(req.params.id);
  readState.parse(req.body);
  const current = (await inbox(uid)).find((item) => item.id === id);
  if (!current) throw new AppError('This notification is unavailable.', 404, 'NOTIFICATION_NOT_FOUND');
  if (!current.isRead) await receipts(uid).doc(id).set({ read: true });
  res.json(successResponse({ id, read: true }));
}));

// A push carries only an opaque notification ID. Resolve the destination for the
// signed-in owner against the still-active trip, never trust a bus ID in a push.
router.get('/notifications/:id/tracking', asyncHandler(async (req, res) => {
  const uid = req.user!.uid;
  const id = documentId.parse(req.params.id);
  const [profile, notice, settings] = await Promise.all([studentProfile(uid), notifications().doc(id).get(), getTransitSettings()]);
  const unavailable = () => new AppError('This bus alert is no longer available.', 404, 'ARRIVAL_UNAVAILABLE');
  const data = notice.data();
  if (!data || data.userId !== uid || data.type !== 'bus_approaching' || data.relatedRouteId !== profile.preferredRouteId ||
      data.relatedStopId !== profile.preferredStopId || !settings.campus || data.relatedStopId === settings.campus.stopId) throw unavailable();
  const parsed = z.object({ relatedBusId: documentId, relatedTripId: documentId, relatedRouteId: documentId, relatedStopId: documentId }).passthrough().safeParse(data);
  if (!parsed.success) throw unavailable();
  const { relatedBusId, relatedTripId, relatedRouteId, relatedStopId } = parsed.data;
  const [trip, bus, route, stop] = await db.getAll(db.collection(COLLECTIONS.TRIPS).doc(relatedTripId), db.collection(COLLECTIONS.BUSES).doc(relatedBusId),
    db.collection(COLLECTIONS.ROUTES).doc(relatedRouteId), db.collection(COLLECTIONS.STOPS).doc(relatedStopId));
  if (trip.get('status') !== 'in_progress' || trip.get('busId') !== relatedBusId || trip.get('routeId') !== relatedRouteId ||
      !['active', 'delayed'].includes(bus.get('status')) || (bus.get('currentTripId') && bus.get('currentTripId') !== relatedTripId) ||
      (bus.get('currentRouteId') && bus.get('currentRouteId') !== relatedRouteId) || route.get('status') !== 'active' ||
      !['active', 'temporary'].includes(stop.get('status')) || !Array.isArray(route.get('stopSequence')) ||
      !route.get('stopSequence').some((entry: { stopId: string; isPickup: boolean }) => entry.stopId === relatedStopId && entry.isPickup === true)) throw unavailable();
  res.json(successResponse({ busId: relatedBusId, routeId: relatedRouteId }));
}));

const preferencesSchema = z.object({
  pushConsent: z.boolean(), announcements: z.boolean(), busApproaching: z.boolean(),
  delays: z.boolean(), cancellations: z.boolean(), routeChanges: z.boolean(),
}).partial().strict().refine((value) => Object.keys(value).length > 0, 'Provide a notification preference.');

function preferences(profile: User) {
  const current = profile.notificationPreferences;
  return {
    pushConsent: current?.pushConsent === true,
    announcements: current?.announcements ?? true,
    busApproaching: current?.busApproaching ?? true,
    delays: current?.delays ?? true,
    cancellations: current?.cancellations ?? true,
    routeChanges: current?.routeChanges ?? true,
    campusArrivalMinutes: ARRIVAL_REMINDER_MINUTES,
    studentArrivalMinutes: ARRIVAL_REMINDER_MINUTES,
  };
}

router.get('/notification-preferences', asyncHandler(async (req, res) => {
  const profile = await studentProfile(req.user!.uid);
  res.json(successResponse(preferences(profile)));
}));

router.patch('/notification-preferences', asyncHandler(async (req, res) => {
  const changes = preferencesSchema.parse(req.body);
  const ref = user(req.user!.uid);
  const profile = await db.runTransaction(async (tx) => {
    const existing = (await tx.get(ref)).data() as User | undefined;
    if (!activeStudent(existing)) throw new AppError('An active student profile is required.', 403, 'STUDENT_PROFILE_REQUIRED');
    const updated = { ...existing.notificationPreferences, ...changes, approachingMinutes: ARRIVAL_REMINDER_MINUTES } as NonNullable<User['notificationPreferences']>;
    tx.update(ref, { notificationPreferences: updated, updatedAt: new Date().toISOString() });
    return { ...existing, notificationPreferences: updated };
  });
  res.json(successResponse(preferences(profile)));
}));

router.post('/notification-devices/:id', asyncHandler(async (req, res) => {
  const id = z.guid().parse(req.params.id);
  const { token } = z.object({ token: z.string().min(16).max(4096).regex(/^[\w:.-]+$/) }).strict().parse(req.body);
  await registerNotificationDevice(req.user!.uid, id, token);
  res.json(successResponse({ registered: true }));
}));

router.delete('/notification-devices/:id', asyncHandler(async (req, res) => {
  const id = z.guid().parse(req.params.id);
  await removeNotificationDevice(req.user!.uid, id);
  res.json(successResponse({ registered: false }));
}));

export default router;
