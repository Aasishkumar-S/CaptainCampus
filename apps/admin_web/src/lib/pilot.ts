// Public staging identities. Review any change against the new project registration.
export const pilotProject = 'captain-campus-staging';
export const pilotApi = 'https://captain-campus-staging-api.onrender.com';
export const pilotAdmin = 'https://captain-campus-staging.vercel.app';
export const pilotDatabase = 'https://captain-campus-staging-default-rtdb.asia-southeast1.firebasedatabase.app';

type Env = Readonly<Record<string, string | boolean | undefined>>;
export function resolvePilot(env: Env, origin: string) {
  const stage = env.MODE === 'staging';
  const marked = env.VITE_CAMPUS_ENV === 'staging' || origin === pilotAdmin ||
    env.VITE_FIREBASE_PROJECT_ID === pilotProject || env.VITE_API_BASE_URL === pilotApi + '/api/v1';
  const deny = () => { throw new Error('Invalid staging configuration'); };
  if (!stage) {
    if (marked || (env.VITE_CAMPUS_ENV && !['development', 'production', 'test'].includes(String(env.VITE_CAMPUS_ENV)))) deny();
    return;
  }
  const sender = String(env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? '');
  const appId = String(env.VITE_FIREBASE_APP_ID ?? '');
  const apiKey = String(env.VITE_FIREBASE_API_KEY ?? '');
  const authDomain = pilotProject + '.firebaseapp.com';
  if (env.VITE_CAMPUS_ENV !== 'staging' || origin !== pilotAdmin ||
      env.VITE_USE_FIREBASE_EMULATOR !== 'false' || env.VITE_API_BASE_URL !== pilotApi + '/api/v1' ||
      env.VITE_FIREBASE_PROJECT_ID !== pilotProject || env.VITE_FIREBASE_AUTH_DOMAIN !== authDomain ||
      env.VITE_FIREBASE_DATABASE_URL !== pilotDatabase || env.VITE_FIREBASE_STORAGE_BUCKET ||
      !/^\d{6,20}$/.test(sender) || !appId.startsWith('1:' + sender + ':web:') ||
      !/^1:\d+:web:[a-f0-9]{12,64}$/.test(appId) || !/^[\w-]{30,64}$/.test(apiKey)) deny();
  return {
    api: pilotApi + '/api/v1', socket: pilotApi.replace('https:', 'wss:'),
    firebase: { projectId: pilotProject, authDomain, databaseURL: pilotDatabase,
      apiKey, appId, messagingSenderId: sender },
  };
}

export const pilot = resolvePilot(import.meta.env, typeof window === 'undefined' ? '' : window.location.origin);

