import { assertTestFirebaseEnvironment, TEST_FIREBASE_HOSTS, TEST_FIREBASE_PROJECT } from '../config/testFirebase';

process.env.NODE_ENV = 'test';
process.env.PORT = '4001';
if (process.env.CAPTAIN_CAMPUS_INTEGRATION !== '1') {
  Object.assign(process.env, TEST_FIREBASE_HOSTS, { FIREBASE_PROJECT_ID: TEST_FIREBASE_PROJECT });
}
assertTestFirebaseEnvironment();
for (const key of ['FIREBASE_SERVICE_ACCOUNT_PATH', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY',
  'FIREBASE_DATABASE_URL', 'FIREBASE_CONFIG', 'GOOGLE_APPLICATION_CREDENTIALS']) {
  delete process.env[key];
}
process.env.GPS_DEVICE_SECRET = 'test_device_secret';

// Disable noisy logs during test runs
jest.spyOn(console, 'log').mockImplementation(() => {});
jest.spyOn(console, 'info').mockImplementation(() => {});
jest.spyOn(console, 'warn').mockImplementation(() => {});
