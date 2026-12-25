import { Router } from 'express';
import authRouter from './auth';
import busesRouter from './buses';
import routesRouter from './routes';
import stopsRouter from './stops';
import telemetryRouter from './telemetry';
import driversRouter from './drivers';
import tripsRouter from './trips';
import etaRouter from './eta';
import dashboardRouter from './dashboard';
import { announcementsPublicRouter, announcementsAdminRouter } from './announcements';
import missedBusRouter from './missedBus';
import { adminSettingsRouter, publicSettingsRouter } from './settings';
import boardingRouter from './boarding';
import transitRouter from './transit';
import gpsDevicesRouter from './gpsDevices';
import studentsRouter from './students';
import studentNotificationsRouter from './studentNotifications';
import reportsRouter from './reports';
import { driverAdminRouter, driverRouter, trackingSourceRouter } from './driverApp';

const router = Router();

// Health check
router.get('/health', (req, res) => res.json({ success: true, data: { status: 'ok', timestamp: new Date().toISOString() } }));

// Auth
router.use('/', authRouter);

// Public (student) routes
router.use('/buses', busesRouter);
router.use('/routes', routesRouter);
router.use('/stops', stopsRouter);
router.use('/eta', etaRouter);
router.use('/missed-bus', missedBusRouter);
router.use('/announcements', announcementsPublicRouter);
router.use('/settings', publicSettingsRouter);
router.use('/', boardingRouter);
router.use('/transit', transitRouter);
router.use('/me', studentNotificationsRouter);

// GPS telemetry (device auth)
router.use('/telemetry', telemetryRouter);

// Admin routes
router.use('/admin/buses', trackingSourceRouter);
router.use('/admin/buses', busesRouter);        // busesRouter handles its own admin sub-paths
router.use('/admin/routes', routesRouter);
router.use('/admin/stops', stopsRouter);
router.use('/admin/drivers', driverAdminRouter);
router.use('/driver', driverRouter);
router.use('/admin/drivers', driversRouter);
router.use('/admin/trips', tripsRouter);
router.use('/admin/dashboard', dashboardRouter);
router.use('/admin/announcements', announcementsAdminRouter);
router.use('/admin/settings', adminSettingsRouter);
router.use('/admin/gps-devices', gpsDevicesRouter);
router.use('/admin/students', studentsRouter);
router.use('/admin/reports', reportsRouter);

export default router;
