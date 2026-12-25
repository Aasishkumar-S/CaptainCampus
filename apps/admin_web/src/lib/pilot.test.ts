import { describe, expect, it } from 'vitest';
import { pilotAdmin, pilotApi, pilotDatabase, pilotProject, resolvePilot } from './pilot';

const env = {
  MODE: 'staging', VITE_CAMPUS_ENV: 'staging', VITE_USE_FIREBASE_EMULATOR: 'false',
  VITE_API_BASE_URL: pilotApi + '/api/v1', VITE_FIREBASE_PROJECT_ID: pilotProject,
  VITE_FIREBASE_AUTH_DOMAIN: pilotProject + '.firebaseapp.com',
  VITE_FIREBASE_DATABASE_URL: pilotDatabase, VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789',
  VITE_FIREBASE_APP_ID: '1:123456789:web:aaaaaaaaaaaa', VITE_FIREBASE_API_KEY: 'x'.repeat(39),
};
describe('staging browser boundary', () => {
  it('derives secure sockets and never uses the local default', () => {
    expect(resolvePilot(env, pilotAdmin)?.socket).toBe(pilotApi.replace('https:', 'wss:'));
    expect(resolvePilot({ MODE: 'test' }, 'http://localhost')).toBeUndefined();
  });
  it('denies partial identities and host changes', () => {
    for (const name of Object.keys(env)) expect(() => resolvePilot({ ...env, [name]: '' }, pilotAdmin)).toThrow();
    for (const endpoint of [pilotApi + '.invalid/api/v1', pilotApi.replace('https:', 'http:') + '/api/v1',
      pilotApi + '/api/v1?redirect=1', '/api/v1']) {
      expect(() => resolvePilot({ ...env, VITE_API_BASE_URL: endpoint }, pilotAdmin)).toThrow();
    }
    expect(() => resolvePilot(env, pilotAdmin + '.invalid')).toThrow();
    expect(() => resolvePilot({ ...env, VITE_USE_FIREBASE_EMULATOR: 'true' }, pilotAdmin)).toThrow();
    expect(() => resolvePilot({ ...env, VITE_FIREBASE_DATABASE_URL: 'https://other.invalid' }, pilotAdmin)).toThrow();
    expect(() => resolvePilot({ ...env, VITE_FIREBASE_PROJECT_ID: 'wrong-project' }, pilotAdmin)).toThrow();
  });
});
