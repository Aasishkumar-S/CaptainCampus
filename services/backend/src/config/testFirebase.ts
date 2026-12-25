export const TEST_FIREBASE_PROJECT = 'demo-captain-campus';
export const TEST_FIREBASE_HOSTS = {
  FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
  FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  FIREBASE_DATABASE_EMULATOR_HOST: '127.0.0.1:9000',
};

export function assertTestFirebaseEnvironment(): void {
  if (process.env.FIREBASE_PROJECT_ID !== TEST_FIREBASE_PROJECT ||
      Object.entries(TEST_FIREBASE_HOSTS).some(([name, host]) => process.env[name] !== host)) {
    throw new Error('Tests require the demo-captain-campus project and all three loopback Firebase emulators');
  }
}

export function simulationEnvironment(): boolean {
  try {
    assertTestFirebaseEnvironment();
    return true;
  } catch {
    return false;
  }
}
