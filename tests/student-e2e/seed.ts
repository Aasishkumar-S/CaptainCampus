import { assertTestFirebaseEnvironment } from '../../services/backend/src/config/testFirebase';
import { studentEmail } from '../admin-e2e/fixtures';

async function seed() {
  if (process.env.NODE_ENV !== 'test') throw new Error('Student tests require test mode.');
  assertTestFirebaseEnvironment();
  const { closeFirebaseApp, auth, db, rtdb } = await import('../../services/backend/src/config/firebase');
  try {
    const student = await auth.getUserByEmail(studentEmail);
    const now = Date.now();
    const scheduledStart = new Date(now).toISOString();
    const batch = db.batch();
    for (const [id, name] of [
      ['device-fresh', 'MAESTRO-FRESH'],
      ['device-stale', 'MAESTRO-STALE'],
      ['device-unavailable', 'MAESTRO-NO-GPS'],
    ]) {
      batch.set(db.collection('buses').doc(id), {
        busId: id, busNumber: name, registrationNumber: name,
        capacity: 30, status: 'active', currentRouteId: 'route-e2e',
      });
      batch.set(db.collection('trips').doc(id), {
        tripId: id, busId: id, routeId: 'route-e2e', status: 'in_progress',
        actualStart: scheduledStart, scheduledStart,
      });
    }
    batch.set(db.collection('settings').doc('transit'), { staleGpsThresholdSeconds: 1800 }, { merge: true });
    batch.set(db.collection('users').doc(student.uid), {
      preferredStopId: 'origin-e2e', preferredRouteId: 'route-e2e',
    }, { merge: true });
    for (const [id, title] of [['device-notice-a', 'Maestro Campus Notice'], ['device-notice-b', 'Maestro Shuttle Notice']]) {
      batch.set(db.collection('announcements').doc(id), {
        title, message: 'This notice was created for the local Android tests.', severity: 'info',
        status: 'published', createdAt: scheduledStart, publishAt: scheduledStart,
      });
      batch.delete(db.collection('notificationReadStates').doc(student.uid).collection('items').doc(id));
    }
    await batch.commit();
    await rtdb.ref('liveLocations').update(Object.fromEntries([
      ['device-fresh', now], ['device-stale', now - 7200_000],
    ].map(([id, timestamp]) => [id, {
      busId: id, tripId: id, latitude: 10, longitude: 78, source: 'gps_device', timestamp,
    }])));
  } finally {
    await closeFirebaseApp();
  }
}

void seed().catch(() => {
  console.error('Failed to seed isolated student fixtures.');
  process.exitCode = 1;
});
