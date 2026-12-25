import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { getStorage } from 'firebase-admin/storage';
import { assertTestFirebaseEnvironment, TEST_FIREBASE_HOSTS, TEST_FIREBASE_PROJECT } from '../src/config/testFirebase';

const integration = process.env.CAPTAIN_CAMPUS_INTEGRATION === '1' && process.env.FIREBASE_STORAGE_EMULATOR_HOST === '127.0.0.1:9199';

describe('loopback Firebase Storage ownership rules', { skip: !integration }, () => {
  const bucket = `${TEST_FIREBASE_PROJECT}.appspot.com`;
  const origin = `http://127.0.0.1:9199/v0/b/${bucket}/o`;
  const prefix = randomUUID();
  const sample = new Uint8Array([137, 80, 78, 71]);
  let owner: { localId: string; idToken: string };
  let other: { localId: string; idToken: string };
  let firebase: typeof import('../src/config/firebase');

  async function account(label: string) {
    const response = await fetch(`http://${TEST_FIREBASE_HOSTS.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: `${label}-${prefix}@example.test`, password: 'synthetic-storage-test-password', returnSecureToken: true }),
    });
    if (!response.ok) throw new Error(`Synthetic Auth sign-up failed (${response.status})`);
    return await response.json() as { localId: string; idToken: string };
  }

  async function status(method: string, path: string, token?: string, contentType = 'image/png', body = sample) {
    const headers: Record<string, string> = token ? { authorization: `Firebase ${token}` } : {};
    if (method === 'POST') headers['content-type'] = contentType;
    const url = method === 'POST' ? `${origin}?name=${encodeURIComponent(path)}` : `${origin}/${encodeURIComponent(path)}`;
    const response = await fetch(url, { method, headers, ...(method === 'POST' ? { body } : {}) });
    await response.body?.cancel();
    return response.status;
  }

  before(async () => {
    assertTestFirebaseEnvironment();
    if (process.env.STORAGE_EMULATOR_HOST && process.env.STORAGE_EMULATOR_HOST !== 'http://127.0.0.1:9199') {
      throw new Error('Storage SDK must use the loopback emulator.');
    }
    process.env.NODE_ENV = 'test';
    firebase = await import('../src/config/firebase');
    owner = await account('storage-owner');
    other = await account('storage-other');
  });
  after(async () => { if (firebase) await firebase.closeFirebaseApp(); });

  it('limits profile photos to the owner and enforces type and size', async () => {
    const path = `users/${owner.localId}/profile/${prefix}.png`;
    assert.equal(await status('POST', path, other.idToken), 403);
    assert.equal(await status('POST', path, owner.idToken, 'text/plain'), 403);
    assert.equal(await status('POST', path, owner.idToken, 'image/png', new Uint8Array(5 * 1024 * 1024)), 403);
    assert.equal(await status('POST', path, owner.idToken), 200);
    assert.equal(await status('GET', path, owner.idToken), 200);
    assert.equal(await status('GET', path, other.idToken), 403);
    assert.equal(await status('GET', path), 403);
    assert.equal(await status('DELETE', path, other.idToken), 403);
    assert.equal(await status('DELETE', path, owner.idToken), 204);
  });

  it('allows only server writes to public assets and denies other client paths', async () => {
    const path = `public/${prefix}.png`;
    const file = getStorage(firebase.firebaseApp).bucket(bucket).file(path);
    await file.save(Buffer.from(sample), { contentType: 'image/png', resumable: false });
    const [bytes] = await file.download();
    assert.equal(bytes.equals(Buffer.from(sample)), true);
    assert.equal(await status('GET', path, owner.idToken), 200);
    assert.equal(await status('GET', path), 403);
    assert.equal(await status('POST', path, owner.idToken), 403);
    assert.equal(await status('DELETE', path, owner.idToken), 403);
    assert.equal(await status('POST', `private/${prefix}.png`, owner.idToken), 403);
  });
});
