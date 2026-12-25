import { defineConfig } from '@playwright/test';
import { TEST_FIREBASE_HOSTS, TEST_FIREBASE_PROJECT } from './services/backend/src/config/testFirebase';

if (process.env.CAPTAIN_CAMPUS_BROWSER_TEST !== '1') {
  throw new Error('Run browser tests through the isolated Firebase emulator command.');
}
for (const [name, host] of Object.entries(TEST_FIREBASE_HOSTS)) {
  if (process.env[name] !== host) throw new Error('All Firebase emulators must use the configured loopback ports.');
}

export default defineConfig({
  testDir: 'tests/admin-e2e',
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  outputDir: 'test-results/admin-e2e',
  use: {
    baseURL: 'http://127.0.0.1:5178',
    browserName: 'chromium',
    headless: true,
    serviceWorkers: 'block',
  },
  webServer: [
    {
      command: 'node node_modules/tsx/dist/cli.mjs tests/admin-e2e/backend.ts',
      url: 'http://127.0.0.1:4010/api/v1/health',
      reuseExistingServer: false,
      timeout: 90_000,
      env: { NODE_ENV: 'test', FIREBASE_PROJECT_ID: TEST_FIREBASE_PROJECT },
    },
    {
      command: 'node ../../node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5178 --strictPort --mode e2e',
      cwd: 'apps/admin_web',
      url: 'http://127.0.0.1:5178',
      reuseExistingServer: false,
      timeout: 90_000,
      env: {
        NODE_ENV: 'development', VITE_USE_FIREBASE_EMULATOR: 'true',
        VITE_API_BASE_URL: 'http://127.0.0.1:4010/api/v1', VITE_GOOGLE_MAPS_API_KEY: '',
      },
    },
  ],
});
