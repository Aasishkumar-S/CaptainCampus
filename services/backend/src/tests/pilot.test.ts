import { pilotAdmin, pilotApi, pilotDatabase, pilotMember, pilotProject, safetyRequest, secureRequest, validatePilot } from '../config/pilot';
import { PilotGate, validWindow } from '../services/pilotControl';
import { pilotTarget } from '../services/pilotPush';
import { tokenKey } from '../services/notificationDevices';

const env = {
  NODE_ENV: 'production', CAMPUS_ENV: 'staging', CORS_ORIGIN: pilotAdmin, FIREBASE_PROJECT_ID: pilotProject,
  RENDER_EXTERNAL_URL: pilotApi, PILOT_API_ORIGIN: pilotApi, FIREBASE_DATABASE_URL: pilotDatabase,
  FIREBASE_SERVICE_ACCOUNT_PATH: '/synthetic/unread',
};
const zero = { reads: 0, writes: 0, firestoreBytes: 0, connections: 0, databaseBytes: 0, downloads: 0, outbound: 0 };
const now = 500000;
const lease = { observedAt: now, expiresAt: now + 120000, enabled: true, usage: zero, projected: zero, pushes: 0 };

describe('staging boundary (no cloud client)', () => {
  it('rejects partial registration, preinitialized apps, emulator mixing and incorrect projects', () => {
    expect(validatePilot(env)).toBe(true);
    for (const name of Object.keys(env)) expect(() => validatePilot({ ...env, [name]: '' })).toThrow();
    expect(validatePilot({ NODE_ENV: 'test' })).toBe(false);
    expect(() => validatePilot(env, true)).toThrow();
    for (const bad of [{ FIREBASE_PROJECT_ID: 'other' }, { FIREBASE_DATABASE_URL: pilotDatabase + '.invalid' },
      { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }, { GOOGLE_CLOUD_PROJECT: 'other' },
      { PILOT_API_ORIGIN: pilotApi.replace('https:', 'http:') }, { CAMPUS_ENV: 'production' },
      { CORS_ORIGIN: pilotAdmin + '.invalid' }, { GOOGLE_APPLICATION_CREDENTIALS: '/unread' }]) {
      expect(() => validatePilot({ ...env, ...bad })).toThrow();
    }
  });

  it('requires trusted TLS termination and an exact host and browser origin', () => {
    const headers = { host: new URL(pilotApi).host, origin: pilotAdmin, 'x-forwarded-proto': 'https' };
    expect(secureRequest({ headers })).toBe(true);
    for (const bad of [{ host: headers.host + '.invalid' }, { origin: 'null' }, { 'x-forwarded-proto': 'http' }]) {
      expect(secureRequest({ headers: { ...headers, ...bad } })).toBe(false);
    }
  });

  it('requires a provisioned active synthetic identity bound to the token email', () => {
    const p = { role: 'driver', status: 'active', pilot: true, email: 'driver@example.test' };
    expect(pilotMember('driver', p, p.email)).toBe(true);
    for (const bad of [{ pilot: false }, { status: 'suspended' }, { role: 'other' }, { email: 'person@invalid.test' }]) {
      const profile = { ...p, ...bad };
      expect(pilotMember('driver', profile, profile.email)).toBe(false);
    }
    expect(pilotMember('driver', p, 'new@example.test')).toBe(false);
    expect(pilotMember('driver', undefined, p.email)).toBe(false);
  });

  it('only exempts trip termination, emergency stop and device removal from the pilot budget', () => {
    const trip = '/api/v1/driver/trips/demo/';
    for (const operation of ['end', 'emergency-stop']) expect(safetyRequest('POST', trip + operation)).toBe(true);
    for (const operation of ['start', 'resume', 'end/extra']) expect(safetyRequest('POST', trip + operation)).toBe(false);
    expect(safetyRequest('DELETE', '/api/v1/me/notification-devices/demo')).toBe(true);
    expect(safetyRequest('POST', '/api/v1/driver/telemetry/heartbeat')).toBe(false);
  });

  it('fails shut on missing, future, invalid and expired monitoring or projected quota breaches', () => {
    expect(validWindow(lease, now)).toBe(true);
    expect(validWindow(undefined, now)).toBe(false);
    expect(validWindow(lease, now - 1)).toBe(false);
    expect(validWindow(lease, lease.expiresAt)).toBe(false);
    for (const [metric, value] of Object.entries({ reads: 35000, writes: 14000, firestoreBytes: 751619276,
      connections: 70, databaseBytes: 700000000, downloads: 7000000000, outbound: 3500000000 })) {
      expect(validWindow({ ...lease, projected: { ...zero, [metric]: value } }, now)).toBe(false);
      expect(validWindow({ ...lease, usage: { ...zero, [metric]: -1 } }, now)).toBe(false);
    }
  });

  it('latches a local stop and never resumes on a refreshed sample', () => {
    const gate = new PilotGate();
    expect(gate.active(now)).toBe(false);
    gate.update(lease, now);
    expect(gate.reserve(1, now)).toBe(true);
    expect(gate.reserve(10000000, now)).toBe(false);
    gate.update(lease, now);
    expect(gate.active(now)).toBe(false);
  });

  it('trips on sustained process pressure and missing measurement data', () => {
    for (const [ram, cpu, duration] of [[384 * 1024 ** 2, 0, 120000], [0, 0.08, 300000]]) {
      const gate = new PilotGate();
      gate.update(lease, now);
      gate.pressure(ram, cpu, now);
      gate.pressure(ram, cpu, now + duration - 1);
      gate.update({ ...lease, observedAt: now + duration, expiresAt: now + duration + 30000 }, now + duration);
      expect(gate.active(now + duration)).toBe(true);
      gate.pressure(ram, cpu, now + duration);
      expect(gate.active(now + duration)).toBe(false);
    }
    const gate = new PilotGate();
    gate.update(lease, now);
    gate.update(undefined, now + 1);
    expect(gate.active(now + 1)).toBe(false);
    expect(validWindow({ ...lease, projected: { ...zero, reads: NaN } }, now)).toBe(false);
  });

  it('rejects ambient credentials, invalid push approval and mixed environments', () => {
    for (const bad of [{ PILOT_FCM_ENABLED: 'true' }, { FIREBASE_CONFIG: '{}' },
      { CORS_ORIGIN: 'https://admin.invalid' }, { FIREBASE_SERVICE_ACCOUNT_PATH: '' },
      { CAMPUS_ENV: 'stagng' }, { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }]) {
      expect(() => validatePilot({ ...env, ...bad })).toThrow();
    }
  });

  it('denies FCM by default and binds an approved device to exactly one synthetic owner', () => {
    const device = { userId: 'student', installationId: 'sample', token: 'synthetic', key: tokenKey('synthetic') };
    const approval = { PILOT_FCM_ENABLED: 'true', PILOT_STUDENT_UID: device.userId,
      PILOT_INSTALLATION_ID: device.installationId, PILOT_DEVICE_SHA256: device.key };
    expect(pilotTarget(device, {})).toBe(false);
    expect(pilotTarget(device, approval)).toBe(true);
    for (const field of Object.keys(device)) expect(pilotTarget({ ...device, [field]: 'other' }, approval)).toBe(false);
  });
});
