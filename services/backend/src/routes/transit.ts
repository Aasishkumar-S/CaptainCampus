import { Router } from 'express';
import { COLLECTIONS } from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { locationViewerLimiter } from '../middleware/rateLimiter';
import { verifyFirebaseToken } from '../middleware/auth';
import { asyncHandler } from '../middleware/errorHandler';
import { successResponse } from '../utils/responseHelpers';
import { getTransitLocations } from '../utils/transitLocations';
import { documentId } from './boarding';

const router = Router();
router.use(verifyFirebaseToken);
router.get('/trips', asyncHandler(async (req, res) => {
  const routeId = documentId.optional().parse(req.query.routeId);
  const collection = db.collection(COLLECTIONS.TRIPS);
  const snapshot = await (routeId ? collection.where('routeId', '==', routeId) : collection)
    .where('status', 'in', ['scheduled', 'in_progress', 'delayed', 'completed']).get();
  const trips = snapshot.docs.map((doc) => {
    const { busId, routeId: route, status, scheduledStart, scheduledEnd, actualStart, actualEnd } = doc.data();
    return { tripId: doc.id, busId, routeId: route, status, scheduledStart, scheduledEnd, actualStart, actualEnd };
  }).filter((trip) => trip.status === 'in_progress' ||
    [trip.scheduledStart, trip.actualEnd].some((value) => Date.parse(value) >= Date.now() - 86_400_000));
  res.set('Cache-Control', 'no-store').json(successResponse(trips));
}));

router.get('/locations', locationViewerLimiter, asyncHandler(async (_req, res) => {
  res.set('Cache-Control', 'no-store').json(successResponse(await getTransitLocations()));
}));

export default router;
