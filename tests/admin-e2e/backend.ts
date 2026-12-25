import http from 'node:http';
import { Server as SocketServer } from 'socket.io';
import { attachTrackingSockets } from '../../services/backend/src/services/trackingSockets';
import { startTransitLocationFeed } from '../../services/backend/src/utils/transitLocations';
import express from 'express';
import cors from 'cors';
import { assertTestFirebaseEnvironment } from '../../services/backend/src/config/testFirebase';
import { closeFirebaseApp, auth, db } from '../../services/backend/src/config/firebase';
import api from '../../services/backend/src/routes';
import { errorHandler } from '../../services/backend/src/middleware/errorHandler';
import { adminEmail, browserOrigin, otherEmail, password, studentEmail } from './fixtures';

async function start() {
  if (process.env.NODE_ENV !== 'test' || process.env.CAPTAIN_CAMPUS_BROWSER_TEST !== '1') {
    throw new Error('The browser fixture server requires test mode.');
  }
  assertTestFirebaseEnvironment();
  const users = [
    { email: adminEmail, name: 'Browser Admin', role: 'admin' },
    { email: studentEmail, name: 'Synthetic Eligible Student', role: 'student', preferredRouteId: 'route-e2e', preferredStopId: 'origin-e2e', studentId: '00123' },
    { email: otherEmail, name: 'Synthetic Other Student', role: 'student', status: 'active', studentId: '00124' },
  ];
  const batch = db.batch();
  for (const { email, ...profile } of users) {
    const user = await auth.createUser({ email, password, displayName: profile.name });
    batch.set(db.collection('users').doc(user.uid), { email, status: 'active', ...profile, createdAt: new Date().toISOString() });
  }
  const put = (collection: string, id: string, data: object) => batch.set(db.collection(collection).doc(id), data);
  const stops = [
    ['origin-e2e', 'Synthetic Origin', 10],
    ['middle-e2e', 'Synthetic Library', 10.01],
    ['campus-e2e', 'Synthetic Campus', 10.02],
  ] as const;
  for (const [stopId, name, latitude] of stops) {
    put('stops', stopId, { stopId, name, latitude, longitude: 78, status: 'active' });
  }
  put('routes', 'route-e2e', {
    routeId: 'route-e2e', routeCode: 'E2E-TRIP', routeName: 'Synthetic Trip Loop', status: 'active', direction: 'inbound',
    originStopId: 'origin-e2e', destinationStopId: 'campus-e2e', operatingDays: ['MON'],
    stopSequence: stops.map(([stopId], i) => ({ stopId, sequence: i + 1, isPickup: i < 2, isDropoff: true })),
  });
  put('buses', 'bus-e2e', {
    busId: 'bus-e2e', busNumber: 'E2E-TRIP-BUS', registrationNumber: 'TN01AA1001', capacity: 30,
    status: 'active', currentRouteId: 'route-e2e', driverId: 'driver-e2e',
  });
  put('drivers', 'driver-e2e', {
    driverId: 'driver-e2e', name: 'Synthetic Trip Driver', phone: '0000000100',
    licenceNumber: 'E2E-LIC-001', licenceExpiry: '2035-01-01', status: 'active', currentBusId: 'bus-e2e',
  });
  const scheduledStart = new Date().toISOString();
  put('trips', 'report-trip-e2e', {
    tripId: 'report-trip-e2e', routeId: 'route-e2e', busId: 'report-only-bus',
    driverId: 'driver-e2e', status: 'completed', scheduledStart,
  });
  put('settings', 'transit', {
    maxWalkingDistanceMeters: 800,
    campus: { stopId: 'campus-e2e', name: 'Synthetic Campus', latitude: 10.02, longitude: 78 },
  });
  await batch.commit();

  // The API routes use the same authorization and export code as the application.
  // Firebase config in test mode disables FCM and requires loopback on initialization.
  const app = express();
  app.use(cors({ origin: browserOrigin }));
  app.use(express.json());
  app.use('/api/v1', api);
  app.use(errorHandler);
  const server = http.createServer(app);
  const io = new SocketServer(server, { cors: { origin: browserOrigin } });
  const stopFeed = startTransitLocationFeed();
  const stopSockets = attachTrackingSockets(io);
  server.listen(4010, '127.0.0.1');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      stopSockets(); stopFeed();
      io.close(() => { void closeFirebaseApp().finally(() => process.exit(0)); });
    });
  }
}

void start().catch(() => {
  console.error('The isolated browser fixture server could not start.');
  process.exit(1);
});
