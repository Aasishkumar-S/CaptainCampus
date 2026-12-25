import type * as FirebaseFirestore from 'firebase-admin/firestore';
import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { Announcement, COLLECTIONS, User } from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { optionalAuth, verifyFirebaseToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/rbac';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { successResponse, paginatedResponse } from '../utils/responseHelpers';
import { writeAuditLog } from '../utils/auditLogger';
import { publishedAnnouncement, visibleAnnouncement } from '../utils/announcementAudience';
import { createAnnouncementSchema, updateAnnouncementSchema } from '../validation/announcementSchemas';
import { NotificationService } from '../services/notificationService';
import { documentId } from './boarding';

const announcements = () => db.collection(COLLECTIONS.ANNOUNCEMENTS);
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

async function validateTargets(data: Partial<Announcement>): Promise<void> {
  if (data.affectedBusIds?.length) {
    throw new AppError('Bus-targeted delivery is unavailable. Choose routes or boarding stops.', 400, 'BUS_TARGET_UNSUPPORTED');
  }
  const refs = [
    ...(data.affectedRouteIds ?? []).map((id) => db.collection(COLLECTIONS.ROUTES).doc(id)),
    ...(data.affectedStopIds ?? []).map((id) => db.collection(COLLECTIONS.STOPS).doc(id)),
  ];
  if (refs.length && (await db.getAll(...refs)).some((doc) => !doc.exists)) {
    throw new AppError('One or more announcement targets do not exist.', 400, 'INVALID_ANNOUNCEMENT_TARGET');
  }
}

function firstDeliveryStatus(item: Announcement) {
  if (item.status !== 'published') return 'not_requested';
  return publishedAnnouncement(item, Date.now()) ? 'pending' : 'deferred';
}

async function deliver(ref: FirebaseFirestore.DocumentReference, item: Announcement, retry = false): Promise<Announcement> {
  const { sentCount, failedCount, retryableCount } = await NotificationService.sendCampusAlert({
    title: item.title, body: item.message, type: 'announcement',
    targetRouteIds: item.affectedRouteIds, targetStopIds: item.affectedStopIds,
    data: { announcementId: item.announcementId, severity: item.severity }, announcementId: item.announcementId, retry,
  });
  const status = sentCount ? failedCount ? 'partial' : 'sent' : failedCount ? 'failed' : 'no_recipients';
  const result: Partial<Announcement> = {
    deliveryStatus: status, retryableCount, fcmSent: sentCount > 0,
    ...(sentCount > 0 ? { fcmSentAt: item.fcmSentAt ?? new Date().toISOString() } : {}),
  };
  await ref.update(result);
  return { ...item, ...result };
}

async function finishDelivery(ref: FirebaseFirestore.DocumentReference, item: Announcement, retry = false) {
  if (item.deliveryStatus !== 'pending') return item;
  try {
    return await deliver(ref, item, retry);
  } catch {
    // Keep the claim when delivery cannot be confirmed. Retrying an uncertain send can duplicate a push.
    console.warn('Announcement delivery state could not be confirmed');
    return item;
  }
}

export const announcementsPublicRouter = Router();
announcementsPublicRouter.get('/', optionalAuth, asyncHandler(async (req, res) => {
  const routeId = documentId.optional().parse(req.query.routeId);
  const isAdmin = req.user?.role === 'admin' || req.user?.role === 'super_admin';
  const [snapshot, profile] = await Promise.all([
    announcements().where('status', '==', 'published').get(),
    req.user && !isAdmin ? db.collection(COLLECTIONS.USERS).doc(req.user.uid).get() : undefined,
  ]);
  const now = Date.now();
  const items = snapshot.docs.map((doc) => doc.data() as Announcement)
    .filter((item) => publishedAnnouncement(item, now) &&
      (!routeId || !item.affectedRouteIds?.length || item.affectedRouteIds.includes(routeId)) &&
      (isAdmin || visibleAnnouncement(item, profile?.data() as User | undefined)))
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  res.set('Cache-Control', 'no-store').json(successResponse(isAdmin ? items : items.map((item) => ({
    announcementId: item.announcementId, title: item.title, message: item.message, severity: item.severity,
    affectedRouteIds: item.affectedRouteIds, affectedStopIds: item.affectedStopIds, createdAt: item.createdAt,
    publishAt: item.publishAt, expiresAt: item.expiresAt, status: item.status,
  }))));
}));

export const announcementsAdminRouter = Router();
announcementsAdminRouter.use(verifyFirebaseToken, requireAdmin, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

announcementsAdminRouter.get('/', asyncHandler(async (req, res) => {
  const { page, pageSize } = z.object({
    page: z.coerce.number().int().min(1).max(1_000_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  }).parse(req.query);
  const collection = announcements();
  const [rows, count] = await Promise.all([
    collection.orderBy('createdAt', 'desc').offset((page - 1) * pageSize).limit(pageSize).get(),
    collection.count().get(),
  ]);
  res.json(successResponse(paginatedResponse(rows.docs.map((doc) => doc.data() as Announcement), count.data().count, page, pageSize)));
}));

announcementsAdminRouter.post('/', asyncHandler(async (req, res) => {
  const data = createAnnouncementSchema.parse(req.body);
  const uid = req.user!.uid;
  const key = z.string().trim().min(8).max(128).regex(/^[\w-]+$/).optional().parse(req.get('Idempotency-Key'));
  const id = key ? digest(uid + ':' + key) : randomUUID();
  const ref = announcements().doc(id);
  const requestRef = db.collection('announcementPublicationRequests').doc(id);
  const signature = digest(JSON.stringify(data));
  const previous = key ? await requestRef.get() : null;
  if (previous?.exists) {
    if (previous.get('signature') !== signature) throw new AppError('This submission key belongs to another announcement.', 409, 'IDEMPOTENCY_CONFLICT');
    return res.status(200).json(successResponse((await ref.get()).data() as Announcement));
  }
  await validateTargets(data);
  const item: Announcement = {
    announcementId: id, title: data.title, message: data.message, severity: data.severity,
    affectedRouteIds: data.affectedRouteIds, affectedStopIds: data.affectedStopIds ?? [], affectedBusIds: [],
    createdBy: uid, createdAt: new Date().toISOString(), status: data.status, fcmSent: false,
    ...(data.publishAt ? { publishAt: data.publishAt } : {}), ...(data.expiresAt ? { expiresAt: data.expiresAt } : {}),
  };
  item.deliveryStatus = firstDeliveryStatus(item);
  const created = await db.runTransaction(async (tx) => {
    const existing = key ? await tx.get(requestRef) : null;
    if (existing?.exists) {
      if (existing.get('signature') !== signature) throw new AppError('This submission key belongs to another announcement.', 409, 'IDEMPOTENCY_CONFLICT');
      return false;
    }
    tx.create(ref, item);
    if (key) tx.create(requestRef, { signature });
    return true;
  });
  if (!created) return res.status(200).json(successResponse((await ref.get()).data() as Announcement));
  const published = await finishDelivery(ref, item);
  await writeAuditLog({
    actorId: uid, actorRole: req.user!.role, action: 'announcement.published',
    affectedCollection: COLLECTIONS.ANNOUNCEMENTS, affectedDocId: id, after: { status: published.status },
  });
  res.status(201).json(successResponse(published, 'Announcement saved.'));
}));

announcementsAdminRouter.patch('/:id', asyncHandler(async (req, res) => {
  const ref = announcements().doc(documentId.parse(req.params.id));
  const updates = updateAnnouncementSchema.parse(req.body);
  await validateTargets(updates);
  const result = await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() as Announcement | undefined;
    if (!current) throw new AppError('Announcement not found.', 404, 'ANNOUNCEMENT_NOT_FOUND');
    if (current.status !== 'draft') {
      if (Object.keys(updates).length === 1 && updates.status === current.status) return { item: current, publish: false };
      throw new AppError('Only drafts can be edited.', 409, 'ANNOUNCEMENT_ALREADY_PUBLISHED');
    }
    const item = { ...current, ...updates };
    const publish = item.status === 'published';
    if (publish && item.affectedBusIds?.length) {
      throw new AppError('Bus-targeted delivery is unavailable.', 400, 'BUS_TARGET_UNSUPPORTED');
    }
    item.deliveryStatus = firstDeliveryStatus(item);
    tx.set(ref, item);
    return { item, publish };
  });
  res.json(successResponse(result.publish ? await finishDelivery(ref, result.item) : result.item));
}));

announcementsAdminRouter.post('/:id/retry-delivery', asyncHandler(async (req, res) => {
  const ref = announcements().doc(documentId.parse(req.params.id));
  const item = await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() as Announcement | undefined;
    if (!current) throw new AppError('Announcement not found.', 404, 'ANNOUNCEMENT_NOT_FOUND');
    if (!publishedAnnouncement(current, Date.now()) || current.affectedBusIds?.length ||
        !['partial', 'failed'].includes(current.deliveryStatus ?? '') || !current.retryableCount) {
      throw new AppError('This announcement has no confirmed retryable push failures.', 409, 'NO_RETRYABLE_DELIVERY');
    }
    tx.update(ref, { deliveryStatus: 'pending' });
    return { ...current, deliveryStatus: 'pending' } as Announcement;
  });
  res.json(successResponse(await finishDelivery(ref, item, true)));
}));

announcementsAdminRouter.delete('/:id', asyncHandler(async (req, res) => {
  const id = documentId.parse(req.params.id);
  const ref = announcements().doc(id);
  const item = await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() as Announcement | undefined;
    if (!current) throw new AppError('Announcement not found.', 404, 'ANNOUNCEMENT_NOT_FOUND');
    const status = 'cancelled' as const;
    tx.update(ref, { status });
    return { ...current, status };
  });
  await writeAuditLog({
    actorId: req.user!.uid, actorRole: req.user!.role, action: 'announcement.cancelled',
    affectedCollection: COLLECTIONS.ANNOUNCEMENTS, affectedDocId: id,
  });
  res.json(successResponse(item));
}));
