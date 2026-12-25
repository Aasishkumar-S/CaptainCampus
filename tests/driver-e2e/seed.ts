import { assertTestFirebaseEnvironment } from '../../services/backend/src/config/testFirebase';

import express from 'express';
import { AddressInfo } from 'node:net';

async function seed() {
  if (process.env.NODE_ENV !== 'test') throw new Error('Driver fixtures require test mode.');
  assertTestFirebaseEnvironment();
  const password = process.env.CAPTAIN_DRIVER_FIXTURE_PASSWORD;
  if (!password || password.length < 12) throw new Error('Set a synthetic fixture password of at least 12 characters.');
  const { closeFirebaseApp, auth, db } = await import('../../services/backend/src/config/firebase');
  const driverId = 'driver-h733-fixture';
  const busId = 'driver-h733-bus';
  const routeId = 'driver-h733-route';
  const tripId = 'driver-h733-trip';
  const email = 'driver-h733@example.test';
  try {
    const driver = db.collection('drivers').doc(driverId);
    if ((await driver.get()).exists) throw new Error('Fixture already exists; use it without resetting account or pairing.');
    const now = new Date().toISOString();
    await auth.createUser({ uid: driverId, email, password, disabled: true });
    const batch = db.batch();
    batch.create(driver, { driverId, authUid: driverId, name: 'Synthetic Driver', email, status: 'active', currentBusId: busId, createdAt: now, updatedAt: now });
    batch.create(db.collection('users').doc(driverId), { userId: driverId, name: 'Synthetic Driver', email, role: 'driver', status: 'active', createdAt: now, updatedAt: now });
    batch.create(db.collection('buses').doc(busId), { busId, busNumber: 'DRIVER-TEST', status: 'active', driverId, currentRouteId: routeId, trackingSource: 'mobile_gps', capacity: 30, registrationNumber: 'SYNTHETIC-H733' });
    batch.create(db.collection('routes').doc(routeId), { routeId, routeName: 'Synthetic Driver Loop', routeCode: 'H733', status: 'active', stops: [] });
    batch.create(db.collection('trips').doc(tripId), { tripId, busId, driverId, routeId, status: 'scheduled', scheduledStart: now, createdAt: now, updatedAt: now });
    await batch.commit();
    await auth.updateUser(driverId, { disabled: false });
    if (process.argv.includes('--verify')) {
      const { default: api } = await import('../../services/backend/src/routes');
      const { errorHandler } = await import('../../services/backend/src/middleware/errorHandler');
      const app = express();
      app.use(express.json());
      app.use('/api/v1', api);
      app.use(errorHandler);
      const server = app.listen(0, '127.0.0.1');
      try {
        await new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
        const signIn = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
        });
        if (!signIn.ok) throw new Error('Synthetic driver sign-in failed.');
        const { idToken } = await signIn.json() as { idToken: string };
        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/driver/me`, { headers: { authorization: `Bearer ${idToken}` } });
        const payload = await response.json() as { data?: { driverId: string; bus: { busId: string; trackingSource: string }; trips: { tripId: string }[]; paired: boolean } };
        if (!response.ok || payload.data?.driverId !== driverId || payload.data.bus.busId !== busId || payload.data.bus.trackingSource !== 'mobile_gps' || payload.data.paired || !payload.data.trips.some(trip => trip.tripId === tripId)) throw new Error('Unexpected driver fixture API response.');
        console.log('Synthetic sign-in and authenticated driver API snapshot verified.');
      } finally {
        await new Promise<void>(resolve => server.close(() => resolve()));
      }
    }
    // The administrator issues a five-minute pairing code through the existing UI/API.
    console.log('Isolated driver, bus, route and scheduled trip fixtures created.');
  } finally {
    await closeFirebaseApp();
  }
}

void seed().catch(() => { console.error('Isolated driver fixture creation failed. Check the emulator guard, input and existing fixture.'); process.exitCode = 1; });
