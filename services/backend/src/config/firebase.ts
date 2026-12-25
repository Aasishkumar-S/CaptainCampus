import { staging, validatePilot, pilotCredential } from './pilot';
import { applicationDefault, cert, deleteApp, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getDatabase } from 'firebase-admin/database';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getMessaging, type BatchResponse, type Messaging, type MulticastMessage } from 'firebase-admin/messaging';
import * as path from 'path';
import * as fs from 'fs';
import { assertTestFirebaseEnvironment, TEST_FIREBASE_PROJECT } from './testFirebase';

const isTest = process.env.NODE_ENV === 'test';
if (isTest) {
  assertTestFirebaseEnvironment();
  if (getApps().length) throw new Error('Firebase was initialized before the test safety check');
  initializeApp({
    projectId: TEST_FIREBASE_PROJECT,
    databaseURL: `https://${TEST_FIREBASE_PROJECT}-default-rtdb.firebaseio.com`,
    credential: applicationDefault(),
  });
}

// Configure emulator host environment variables if specified
if (process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
}
if (process.env.FIREBASE_FIRESTORE_EMULATOR_HOST) {
  if (!isTest) process.env.FIRESTORE_EMULATOR_HOST ??= process.env.FIREBASE_FIRESTORE_EMULATOR_HOST;
}
if (process.env.FIREBASE_DATABASE_EMULATOR_HOST) {
  process.env.FIREBASE_DATABASE_EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
}

// Ensure app is only initialized once
if (staging) {
  validatePilot(process.env, getApps().length > 0);
  initializeApp({
    projectId: process.env.FIREBASE_PROJECT_ID!,
    databaseURL: process.env.FIREBASE_DATABASE_URL!,
    credential: cert(pilotCredential(process.env.FIREBASE_SERVICE_ACCOUNT_PATH!)),
  });
} else if (!getApps().length) {
  const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const databaseURL = process.env.FIREBASE_DATABASE_URL;

  let credential: ReturnType<typeof applicationDefault>;

  if (serviceAccountPath) {
    const resolvedPath = path.isAbsolute(serviceAccountPath)
      ? serviceAccountPath
      : path.resolve(process.cwd(), serviceAccountPath);

    if (fs.existsSync(resolvedPath)) {
      credential = cert(resolvedPath);
    } else if (
      process.env.FIREBASE_CLIENT_EMAIL &&
      process.env.FIREBASE_PRIVATE_KEY
    ) {
      credential = cert({
        projectId: projectId || 'captain-campus-dev',
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      });
    } else if (
      process.env.FIREBASE_AUTH_EMULATOR_HOST ||
      process.env.FIREBASE_FIRESTORE_EMULATOR_HOST
    ) {
      // In emulator mode, project ID is sufficient without full service account key
      credential = applicationDefault();
    } else {
      throw new Error(
        `Firebase service account file not found at: ${resolvedPath}. Please check FIREBASE_SERVICE_ACCOUNT_PATH or provide FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY.`
      );
    }
  } else if (
    process.env.FIREBASE_CLIENT_EMAIL &&
    process.env.FIREBASE_PRIVATE_KEY
  ) {
    credential = cert({
      projectId: projectId || 'captain-campus-dev',
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    });
  } else if (
    process.env.FIREBASE_AUTH_EMULATOR_HOST ||
    process.env.FIREBASE_FIRESTORE_EMULATOR_HOST ||
    process.env.NODE_ENV === 'test'
  ) {
    credential = applicationDefault();
  } else {
    throw new Error(
      'Missing Firebase credentials. Please configure either FIREBASE_SERVICE_ACCOUNT_PATH or FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY in your environment.'
    );
  }

  initializeApp({
    credential,
    projectId: projectId || 'captain-campus-dev',
    databaseURL: databaseURL || (projectId ? `https://${projectId}-default-rtdb.firebaseio.com` : undefined),
  });
}

export const firebaseApp = getApp();
export const closeFirebaseApp = () => deleteApp(firebaseApp);
export const db = getFirestore(firebaseApp);
export const rtdb = getDatabase(firebaseApp);
export const auth = getAuth(firebaseApp);
const emulatorActive = isTest || !!(process.env.FIRESTORE_EMULATOR_HOST ||
  process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIREBASE_DATABASE_EMULATOR_HOST);
// The existing registrations use FCM tokens. Keep their supported overload explicit.
export const messaging: Pick<Messaging, 'sendEach'> & {
  sendEachForMulticast(message: MulticastMessage, dryRun?: boolean): Promise<BatchResponse>;
} = emulatorActive || (staging && process.env.PILOT_FCM_ENABLED !== 'true')
  ? { sendEachForMulticast: async () => { throw new Error('FCM is disabled in emulator mode'); },
      sendEach: async () => { throw new Error('FCM is disabled in emulator mode'); } }
  : getMessaging(firebaseApp);

/**
 * Returns Firestore server timestamp sentinel
 */
export function getServerTimestamp(): FieldValue {
  return FieldValue.serverTimestamp();
}
