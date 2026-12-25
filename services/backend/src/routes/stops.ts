import { Router, Request, Response } from 'express';
import { db } from '../config/firebase';
import { verifyFirebaseToken } from '../middleware/auth';
import { isAdminCatalog, requireAdmin, requireCatalogAccess } from '../middleware/rbac';
import { asyncHandler, AppError } from '../middleware/errorHandler';
import { successResponse } from '../utils/responseHelpers';
import { writeAuditLog } from '../utils/auditLogger';
import { createStopSchema, updateStopSchema } from '../validation/stopSchemas';
import { COLLECTIONS, Stop } from '@captain-campus/shared_types';
import { randomUUID } from 'node:crypto';
import { settingsRef } from './settings';

const router = Router();

async function applyStopUpdate(stopId: string, updates: Partial<Stop>) {
  const ref = db.collection(COLLECTIONS.STOPS).doc(stopId);
  return db.runTransaction(async (tx) => {
    const existing = await tx.get(ref);
    if (!existing.exists) throw new AppError('Stop not found.', 404, 'STOP_NOT_FOUND');
    if (updates.status === 'inactive' && (await tx.get(settingsRef())).get('campus.stopId') === stopId) {
      throw new AppError('Select a different canonical campus stop before deactivating this stop.', 409, 'CAMPUS_STOP_REQUIRED');
    }
    const before = existing.data() as Stop;
    tx.update(ref, updates);
    return { before, after: { ...before, ...updates } };
  });
}
/**
 * GET /api/v1/stops
 * List all active stops.
 */
router.get(
  '/',
  verifyFirebaseToken,
  requireCatalogAccess,
  asyncHandler(async (req: Request, res: Response) => {
    const registry = db.collection(COLLECTIONS.STOPS);
    const stopsSnap = await (isAdminCatalog(req) ? registry : registry.where('status', 'in', ['active', 'temporary'])).get();

    const stops: Stop[] = [];
    stopsSnap.forEach((doc) => {
      stops.push({ ...doc.data(), stopId: doc.id } as Stop);
    });

    res.json(successResponse(stops));
  })
);

/**
 * GET /api/v1/stops/:stopId
 * Get single stop.
 */
router.get(
  '/:stopId',
  verifyFirebaseToken,
  asyncHandler(async (req: Request, res: Response) => {
    const { stopId } = req.params;
    const stopSnap = await db.collection(COLLECTIONS.STOPS).doc(stopId).get();

    if (!stopSnap.exists) {
      throw new AppError(`Stop with ID '${stopId}' not found`, 404, 'STOP_NOT_FOUND');
    }

    const stop = stopSnap.data() as Stop;
    res.json(successResponse(stop));
  })
);

/**
 * POST /api/v1/stops
 * Create stop (admin only, validates lat/lng bounds).
 */
router.post(
  '/',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const validatedData = createStopSchema.parse(req.body);

    const stopId = randomUUID();
    const now = new Date().toISOString();

    const newStop: Stop = {
  stopId,
  name: validatedData.name,

  ...(validatedData.shortName != null && {
    shortName: validatedData.shortName,
  }),

  latitude: validatedData.latitude,
  longitude: validatedData.longitude,

  ...(validatedData.address != null && {
    address: validatedData.address,
  }),

  ...(validatedData.description != null && {
    description: validatedData.description,
  }),

  status: validatedData.status,

  ...(validatedData.facilities != null && {
    facilities: validatedData.facilities,
  }),

  createdAt: now,
  updatedAt: now,
};

    await db.collection(COLLECTIONS.STOPS).doc(stopId).set(newStop);

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'stop.created',
      affectedCollection: COLLECTIONS.STOPS,
      affectedDocId: stopId,
      after: newStop as unknown as Record<string, unknown>,
      ipAddress: req.ip,
    });

    res.status(201).json(successResponse(newStop, 'Stop created successfully'));
  })
);

/**
 * PATCH /api/v1/stops/:stopId
 * Update stop (admin only).
 */
router.patch(
  '/:stopId',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { stopId } = req.params;
    const validatedData = updateStopSchema.parse(req.body);

    const updates: Partial<Stop> = {
      ...validatedData,
      updatedAt: new Date().toISOString(),
    };

    const { before: beforeData, after: updatedDoc } = await applyStopUpdate(stopId, updates);

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'stop.updated',
      affectedCollection: COLLECTIONS.STOPS,
      affectedDocId: stopId,
      before: beforeData as unknown as Record<string, unknown>,
      after: updatedDoc as unknown as Record<string, unknown>,
      ipAddress: req.ip,
    });

    res.json(successResponse(updatedDoc, 'Stop updated successfully'));
  })
);

/**
 * DELETE /api/v1/stops/:stopId
 * Deactivate stop (admin only, soft delete).
 */
router.delete(
  '/:stopId',
  verifyFirebaseToken,
  requireAdmin,
  asyncHandler(async (req: Request, res: Response) => {
    const { stopId } = req.params;
    const updates = {
      status: 'inactive' as const,
      updatedAt: new Date().toISOString(),
    };

    const { before: beforeData } = await applyStopUpdate(stopId, updates);

    await writeAuditLog({
      actorId: req.user!.uid,
      actorEmail: req.user!.email,
      actorRole: req.user!.role,
      action: 'stop.deleted',
      affectedCollection: COLLECTIONS.STOPS,
      affectedDocId: stopId,
      before: beforeData as unknown as Record<string, unknown>,
      after: { ...beforeData, ...updates },
      ipAddress: req.ip,
    });

    res.json(successResponse({ stopId, status: 'inactive' }, 'Stop deactivated successfully'));
  })
);

export default router;
