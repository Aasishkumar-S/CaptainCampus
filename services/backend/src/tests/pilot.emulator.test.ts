import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signOut, signInWithEmailAndPassword } from 'firebase/auth';
import { connectDatabaseEmulator, getDatabase, get, ref, set, goOffline } from 'firebase/database';
import { auth, db, closeFirebaseApp } from '../config/firebase';
import { assertTestFirebaseEnvironment, TEST_FIREBASE_HOSTS, TEST_FIREBASE_PROJECT } from '../config/testFirebase';
import { pilotAccess } from '../middleware/pilot';
import { pilotAdmin, pilotApi } from '../config/pilot';
import type { Request, Response } from 'express';

const integration = process.env.CAPTAIN_CAMPUS_INTEGRATION === '1' &&
  process.env.CAPTAIN_CAMPUS_PILOT_RULES === '1' ? describe : describe.skip;
integration('Staging-only rules and pilot membership', () => {
  const project = TEST_FIREBASE_PROJECT;
  const uid = 'synthetic-' + randomUUID(), email = uid + '@example.test';
  const profile = { email, role: 'student', status: 'active', pilot: true, userId: uid };
  const origin = 'http://' + TEST_FIREBASE_HOSTS.FIRESTORE_EMULATOR_HOST;
  let bearer: string;
  const password = randomUUID();
  const control = db.doc('stagingControl/pilot');
  const user = db.doc('users/' + uid);
  async function firestore(path: string, method = 'GET') {
    const response = await fetch(origin + '/v1/projects/' + project + '/databases/(default)/documents/' + path, {
      method, headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
      body: method === 'PATCH' ? JSON.stringify({ fields: { pilot: { booleanValue: true } } }) : undefined,
    });
    await response.arrayBuffer();
    return response.status;
  }
  async function api() {
    const headers = { authorization: 'Bearer ' + bearer, host: new URL(pilotApi).host,
      origin: pilotAdmin, 'x-forwarded-proto': 'https' };
    let status = 0;
    const res = { status(code: number) { status = code; return this; }, json() {} };
    await pilotAccess({ headers, path: '/api/v1/me', method: 'GET' } as unknown as Request,
      res as unknown as Response, () => { status = 200; });
    return status;
  }
  beforeAll(async () => {
    assertTestFirebaseEnvironment();
    await auth.createUser({ uid, email, password });
    const signed = await fetch('http://' + TEST_FIREBASE_HOSTS.FIREBASE_AUTH_EMULATOR_HOST +
      '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    if (!signed.ok) throw new Error('Local account setup failed');
    bearer = (await signed.json() as { idToken: string }).idToken;
    await control.set({ enabled: true, observedAt: Date.now(), expiresAt: Date.now() + 110000 });
  }, 30000);
  afterAll(async () => { await closeFirebaseApp(); });
  it('denies unprovisioned identities and direct grants, accepts only the approved profile', async () => {
    expect(await api()).toBe(403);
    expect(await firestore('users/' + uid, 'PATCH')).toBe(403);
    await user.set(profile);
    expect(await api()).toBe(200);
    expect(await firestore('users/' + uid)).toBe(200);
    expect(await firestore('users/' + uid, 'PATCH')).toBe(403);
    for (const path of ['users/another', 'stagingControl/pilot', 'drivers/sample', 'mobileTracking/sample',
      'arrivalAlertDeliveries/sample', 'notificationInstallations/sample']) expect(await firestore(path)).toBe(403);
    await user.update({ pilot: false });
    expect(await api()).toBe(403);
    expect(await firestore('users/' + uid)).toBe(403);
    await user.update({ pilot: true, sessionRevokedAt: Math.floor(Date.now() / 1000) + 1 });
    expect(await api()).toBe(403);
    expect(await firestore('users/' + uid)).toBe(403);
  }, 30000);
  it('denies direct tracking reads and writes even for a signed-in device', async () => {
    assertTestFirebaseEnvironment();
    const local = initializeApp({
      projectId: project, apiKey: 'demo', databaseURL: 'http://127.0.0.1:9000?ns=' + project + '-default-rtdb',
    }, uid);
    const identity = getAuth(local);
    connectAuthEmulator(identity, 'http://' + TEST_FIREBASE_HOSTS.FIREBASE_AUTH_EMULATOR_HOST, { disableWarnings: true });
    const database = getDatabase(local);
    connectDatabaseEmulator(database, '127.0.0.1', 9000);
    try {
      await signInWithEmailAndPassword(identity, email, password);
      const tracking = ref(database, 'privateMobileTracking/sample');
      await expect(get(tracking)).rejects.toThrow(/permission.denied/i);
      await expect(set(tracking, { synthetic: true })).rejects.toThrow(/permission.denied/i);
    } finally {
      goOffline(database);
      await signOut(identity);
      await deleteApp(local);
    }
  }, 30000);
});
