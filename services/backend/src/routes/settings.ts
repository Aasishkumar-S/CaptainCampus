import type * as FirebaseFirestore from 'firebase-admin/firestore';
import { Router } from 'express';
import { z } from 'zod';
import {
  ARRIVAL_REMINDER_MINUTES, CampusSupport, COLLECTIONS, GPS_STALE_THRESHOLD_MS, MAX_WALKING_DISTANCE_METERS,
  MISSED_BUS_WAIT_WINDOW_MINUTES, TransitSettings, TransitSettingsMetadata,
} from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { simulationEnvironment } from '../config/testFirebase';
import { verifyFirebaseToken } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { requireAdmin } from '../middleware/rbac';
import { successResponse } from '../utils/responseHelpers';

export const settingsRef = () => db.collection('settings').doc('transit');
const stopId = z.string().trim().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);
const campusRef = z.object({ stopId }).passthrough();
const campusSchema = z.object({
  stopId, name: z.string().trim().min(1).max(150),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
}).strict();

const supportSchema = z.object({
  privacyUrl: z.string().trim().url().max(2048).refine((text) => {
    try {
      const url = new URL(text);
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
      return false;
    }
  }, 'Use a public HTTPS policy URL').nullable(),
  email: z.string().trim().email().max(254).nullable(),
  phone: z.string().trim().regex(/^\+?[0-9(). -]{6,25}$/).refine(
    (value) => value.replace(/\D/g, '').length >= 6 && value.replace(/\D/g, '').length <= 16, 'Enter a valid telephone number',
  ).nullable(),
}).strict();
const emptySupport: CampusSupport = { privacyUrl: null, email: null, phone: null };

const settingsSchema = z.object({
  maxWalkingDistanceMeters: z.number().int().min(1).max(10000).default(MAX_WALKING_DISTANCE_METERS),
  maxWaitingMinutes: z.number().int().min(1).max(180).default(MISSED_BUS_WAIT_WINDOW_MINUTES),
  staleGpsThresholdSeconds: z.number().int().min(1).max(3600).default(GPS_STALE_THRESHOLD_MS / 1000),
  arrivalAlertMinutes: z.literal(ARRIVAL_REMINDER_MINUTES).default(ARRIVAL_REMINDER_MINUTES),
  simulationEnabled: z.boolean().default(false),
  campus: campusSchema.nullable().default(null),
  support: supportSchema.optional(),
});
const updateSchema = settingsSchema.partial().extend({
  maxWalkingDistanceMeters: settingsSchema.shape.maxWalkingDistanceMeters.removeDefault().optional(),
  maxWaitingMinutes: settingsSchema.shape.maxWaitingMinutes.removeDefault().optional(),
  staleGpsThresholdSeconds: settingsSchema.shape.staleGpsThresholdSeconds.removeDefault().optional(),
  arrivalAlertMinutes: settingsSchema.shape.arrivalAlertMinutes.removeDefault().optional(),
  simulationEnabled: settingsSchema.shape.simulationEnabled.removeDefault().optional(),
  campus: campusRef.nullable().optional(),
  confirmCampusChange: z.boolean().optional(),
  expectedCampusStopId: stopId.nullable().optional(),
}).strict();

function getCampusId(raw?: FirebaseFirestore.DocumentData): string | null {
  const record = campusRef.safeParse(raw?.campus);
  return record.success ? record.data.stopId : null;
}

function getCampus(doc?: FirebaseFirestore.DocumentSnapshot | null): TransitSettings['campus'] {
  if (!doc?.exists) return null;
  const parsed = campusSchema.safeParse({
    stopId: doc.id, name: doc.get('name'), latitude: doc.get('latitude'), longitude: doc.get('longitude'),
  });
  return parsed.success ? parsed.data : null;
}

async function resolvedSettings(stored?: FirebaseFirestore.DocumentData): Promise<TransitSettings> {
  const id = getCampusId(stored);
  const campus = id ? getCampus(await db.collection(COLLECTIONS.STOPS).doc(id).get()) : null;
  return settingsSchema.parse({ ...stored, campus, arrivalAlertMinutes: ARRIVAL_REMINDER_MINUTES });
}

export async function getTransitSettings(): Promise<TransitSettings> {
  return resolvedSettings((await settingsRef().get()).data());
}

function adminResponse(settings: TransitSettings, stored?: FirebaseFirestore.DocumentData) {
  const metadata: TransitSettingsMetadata = {
    storedFields: (Object.keys(settingsSchema.shape) as Array<keyof TransitSettings>)
      .filter((field) => Object.prototype.hasOwnProperty.call(stored ?? {}, field)),
    simulationEnvironment: simulationEnvironment(),
    storedCampusStopId: getCampusId(stored),
  };
  return { ...successResponse(settings), metadata };
}

export const publicSettingsRouter = Router();
publicSettingsRouter.get('/public', verifyFirebaseToken, asyncHandler(async (_req, res) => {
  const { maxWalkingDistanceMeters, maxWaitingMinutes, staleGpsThresholdSeconds, arrivalAlertMinutes, campus } =
    await getTransitSettings();
  res.set('Cache-Control', 'no-store').json(successResponse({
    maxWalkingDistanceMeters, maxWaitingMinutes, staleGpsThresholdSeconds, arrivalAlertMinutes, campus,
  }));
}));

publicSettingsRouter.get('/support', asyncHandler(async (_req, res) => {
  const support = supportSchema.safeParse((await settingsRef().get()).get('support'));
  res.set('Cache-Control', 'no-store').json(successResponse(support.success ? support.data : emptySupport));
}));

export const adminSettingsRouter = Router();
adminSettingsRouter.use(verifyFirebaseToken, requireAdmin, (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
adminSettingsRouter.get('/', asyncHandler(async (_req, res) => {
  const stored = (await settingsRef().get()).data();
  res.json(adminResponse(await resolvedSettings(stored), stored));
}));

adminSettingsRouter.patch('/', asyncHandler(async (req, res) => {
  const { confirmCampusChange, expectedCampusStopId, campus, ...changes } = updateSchema.parse(req.body);
  if (campus === undefined && !Object.keys(changes).length) {
    throw new AppError('Provide at least one setting.', 400, 'EMPTY_SETTINGS_UPDATE');
  }
  const ref = settingsRef();
  const stored = await db.runTransaction(async (tx) => {
    const existing = (await tx.get(ref)).data();
    const currentId = getCampusId(existing);
    const nextId = campus === undefined ? currentId : campus?.stopId ?? null;
    if (campus !== undefined && expectedCampusStopId !== undefined && expectedCampusStopId !== currentId) {
      throw new AppError('The campus setting changed. Reload Settings before saving.', 409, 'CAMPUS_CHANGED');
    }
    if (currentId && currentId !== nextId && confirmCampusChange !== true) {
      throw new AppError('Confirm the change to the established campus stop.', 409, 'CAMPUS_CONFIRMATION_REQUIRED');
    }
    const canonical = nextId ? getCampus(await tx.get(db.collection(COLLECTIONS.STOPS).doc(nextId))) : null;
    if (campus && !canonical) {
      throw new AppError('Select a registered stop with a valid name and coordinates.', 400, 'INVALID_CAMPUS_STOP');
    }
    const updates = { ...changes, arrivalAlertMinutes: ARRIVAL_REMINDER_MINUTES, ...(campus !== undefined ? { campus: canonical } : {}) };
    const merged = { ...existing, ...updates };
    const settings = settingsSchema.parse({ ...merged, campus: canonical });
    tx.set(ref, updates, { merge: true });
    return { settings, merged };
  });
  res.json(adminResponse(stored.settings, stored.merged));
}));
