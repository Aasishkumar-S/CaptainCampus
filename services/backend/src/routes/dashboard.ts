import { Router } from 'express';
import { COLLECTIONS } from '@captain-campus/shared_types';
import { db } from '../config/firebase';
import { verifyFirebaseToken } from '../middleware/auth';
import { requireAdmin } from '../middleware/rbac';
import { asyncHandler } from '../middleware/errorHandler';
import { getFleetSnapshot } from '../services/fleetSnapshot';
import { getReportTrips } from '../services/reportTrips';
import { successResponse } from '../utils/responseHelpers';

const router = Router();
router.get('/', verifyFirebaseToken, requireAdmin, asyncHandler(async (_req, res) => {
  const now = Date.now();
  const current = getFleetSnapshot(now);
  const [snapshot, weekly, drivers, activeDrivers, audits, announcements] = await Promise.all([
    current,
    getReportTrips('last7', current.then((value) => value.routeLabels), now),
    db.collection(COLLECTIONS.DRIVERS).count().get(),
    db.collection(COLLECTIONS.DRIVERS).where('status', '==', 'active').count().get(),
    db.collection(COLLECTIONS.AUDIT_LOGS).orderBy('timestamp', 'desc').limit(10).select('action', 'timestamp').get(),
    db.collection(COLLECTIONS.ANNOUNCEMENTS).where('status', '==', 'published').orderBy('createdAt', 'desc').limit(5)
      .select('title', 'message', 'severity', 'createdAt').get(),
  ]);
  const { fleet, inactiveBuses, maintenanceBuses, fresh, stale } = snapshot;
  res.set('Cache-Control', 'no-store').json(successResponse({
    fleet, weeklyTrips: weekly.byDate, weeklyPeriod: weekly.period,
    totalBuses: fleet.registeredBuses, activeBuses: fleet.activeBuses, inactiveBuses, maintenanceBuses,
    totalDrivers: drivers.data().count, activeDrivers: activeDrivers.data().count,
    totalRoutes: fleet.registeredRoutes, activeRoutes: fleet.activeRoutes, totalStops: fleet.registeredStops,
    activeTrips: fleet.activeTrips, scheduledTrips: fleet.scheduledTrips, delayedTrips: fleet.delayedTrips,
    gpsDevicesTotal: fleet.registeredGpsDevices, gpsDevicesOnline: fresh, gpsDevicesStale: stale,
    recentAuditLogs: audits.docs.map((doc) => ({ logId: doc.id, ...doc.data() })),
    recentAnnouncements: announcements.docs.map((doc) => ({ announcementId: doc.id, ...doc.data() })),
    generatedAt: new Date(now).toISOString(),
  }));
}));

export default router;
