import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getDatabase, connectDatabaseEmulator } from 'firebase/database';

import { pilot } from './pilot';
const useEmulator = import.meta.env.VITE_USE_FIREBASE_EMULATOR === 'true';
const emulatorProject = 'demo-captain-campus';
const firebaseConfig = pilot?.firebase ?? (useEmulator ? {
  apiKey: 'demo-api-key',
  authDomain: `${emulatorProject}.firebaseapp.com`,
  projectId: emulatorProject,
  databaseURL: `https://${emulatorProject}-default-rtdb.firebaseio.com`,
} : {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'mock-api-key',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'captain-campus-dev.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'captain-campus-dev',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'captain-campus-dev.appspot.com',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '1234567890',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:1234567890:web:abcdef123456',
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL || 'https://captain-campus-dev-default-rtdb.firebaseio.com',
});
if (pilot && getApps().length) throw new Error('Unexpected preinitialized Firebase app');

// Initialize Firebase once
export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const rtdb = getDatabase(app);

// Connect to Emulators if flagged

if (useEmulator && typeof window !== 'undefined') {
  // Check if emulators haven't been connected yet (avoid re-connecting on hot reload)
  const emulatorsConnectedKey = '__FIREBASE_EMULATORS_CONNECTED__';
  if (!(window as unknown as Record<string, boolean>)[emulatorsConnectedKey]) {
    if (app.options.projectId !== emulatorProject) throw new Error('The admin emulator requires the demo project.');
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
    connectDatabaseEmulator(rtdb, '127.0.0.1', 9000);
    (window as unknown as Record<string, boolean>)[emulatorsConnectedKey] = true;
  }
}
