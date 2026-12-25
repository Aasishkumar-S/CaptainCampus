import { Router } from 'express';
import { z } from 'zod';
import { COLLECTIONS, Route, Stop } from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { verifyFirebaseToken } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/errorHandler';
import { successResponse } from '../utils/responseHelpers';
import { getTransitSettings } from './settings';

export const documentId = z.string().trim().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/);

export async function boardingStopIds(): Promise<Set<string>> {
  const { campus } = await getTransitSettings();
  if (!campus) throw new AppError('The college destination must be configured before selecting a boarding stop.', 409, 'CAMPUS_UNCONFIGURED');
  const [campusDoc, stops, routes] = await Promise.all([
    db.collection(COLLECTIONS.STOPS).doc(campus.stopId).get(),
    db.collection(COLLECTIONS.STOPS).where('status', 'in', ['active', 'temporary']).get(),
    db.collection(COLLECTIONS.ROUTES).where('status', '==', 'active').get(),
  ]);
  if (!campusDoc.exists) throw new AppError('The configured college stop is unavailable.', 409, 'CAMPUS_UNCONFIGURED');
  const activeStops = new Set(stops.docs.map((doc) => doc.id));
  return new Set(routes.docs.flatMap((doc) => {
    const route = doc.data() as Route;
    return (route.stopSequence ?? [])
      .filter((stop) => stop.isPickup === true && stop.stopId !== campus.stopId && activeStops.has(stop.stopId))
      .map((stop) => stop.stopId);
  }));
}

const router = Router();
router.get('/boarding-stops', verifyFirebaseToken, asyncHandler(async (_req, res) => {
  res.json(successResponse([...await boardingStopIds()]));
}));
router.patch('/me/preferred-stop', verifyFirebaseToken, asyncHandler(async (req, res) => {
  if (req.user?.role !== 'student') throw new AppError('Only students may set a preferred boarding stop.', 403, 'FORBIDDEN');
  const { preferredStopId } = z.object({ preferredStopId: documentId.nullable() }).strict().parse(req.body);
  if (preferredStopId !== null) {
    const stop = await db.collection(COLLECTIONS.STOPS).doc(preferredStopId).get();
    if (!stop.exists) throw new AppError('Boarding stop not found.', 404, 'STOP_NOT_FOUND');
    if (!(await boardingStopIds()).has(preferredStopId)) {
      throw new AppError('Choose an eligible pickup stop other than the college destination.', 400, 'INELIGIBLE_BOARDING_STOP');
    }
  }
  const ref = db.collection(COLLECTIONS.USERS).doc(req.user.uid);
  await db.runTransaction(async (transaction) => {
    if (!(await transaction.get(ref)).exists) throw new AppError('Student profile not found.', 404, 'PROFILE_NOT_FOUND');
    transaction.update(ref, { preferredStopId, updatedAt: new Date().toISOString() });
  });
  res.json(successResponse({ preferredStopId }));
}));

export default router;
