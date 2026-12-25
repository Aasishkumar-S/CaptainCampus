import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import dotenv from 'dotenv';

dotenv.config();

const projectId = 'demo-captain-campus';
if (process.env.FIREBASE_PROJECT_ID !== projectId ||
    process.env.FIRESTORE_EMULATOR_HOST !== '127.0.0.1:8080') {
  throw new Error('Simulator seeding requires demo-captain-campus and the local Firestore emulator.');
}

export const db = getFirestore(initializeApp({ projectId }));
