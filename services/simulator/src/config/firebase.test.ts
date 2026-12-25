import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deleteApp, getApp } from 'firebase-admin/app';

test('simulator uses its isolated Firestore SDK connection', {
  skip: process.env.CAPTAIN_CAMPUS_INTEGRATION !== '1',
}, async () => {
  assert.equal(process.env.FIREBASE_PROJECT_ID, 'demo-captain-campus');
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:8080');
  const { db } = await import('./firebase');
  const app = getApp();
  assert.equal(app.options.projectId, 'demo-captain-campus');
  const fixture = db.collection('simulatorVerification').doc(randomUUID());
  try {
    await fixture.set({ synthetic: true, value: 1 });
    await db.runTransaction(async tx => {
      const current = await tx.get(fixture);
      assert.equal(current.get('synthetic'), true);
      tx.update(fixture, { value: 2 });
    });
    assert.equal((await fixture.get()).get('value'), 2);
  } finally {
    await fixture.delete();
    await deleteApp(app);
  }
});
