// Public staging identities. Review any change against the new project registration.
export const pilotProject = 'captain-campus-staging';
export const pilotApi = 'https://captain-campus-staging-api.onrender.com';
export const pilotAdmin = 'https://captain-campus-staging.vercel.app';
export const pilotDatabase = 'https://captain-campus-staging-default-rtdb.asia-southeast1.firebasedatabase.app';

import { readFileSync } from 'node:fs';
import type { Request } from 'express';

type Env = NodeJS.ProcessEnv;
const invalid = () => new Error('Staging identity mismatch. Startup denied.');

export function validatePilot(env: Env, initialized = false) {
  const stage = env.CAMPUS_ENV;
  const marked = env.FIREBASE_PROJECT_ID === pilotProject ||
    [env.PILOT_API_ORIGIN, env.RENDER_EXTERNAL_URL, env.FIREBASE_DATABASE_URL, env.CORS_ORIGIN, env.FIREBASE_PROJECT_ID,
      env.GCLOUD_PROJECT, env.GOOGLE_CLOUD_PROJECT].some(value => value?.includes(pilotProject)) ||
    Object.keys(env).some(k => k.startsWith('PILOT_'));
  if (stage !== 'staging') {
    if (marked || (stage && !['production', 'development', 'test'].includes(stage))) throw invalid();
    return false;
  }
  if (initialized || env.NODE_ENV !== 'production' || env.FIREBASE_PROJECT_ID !== pilotProject ||
      env.FIREBASE_DATABASE_URL !== pilotDatabase || env.CORS_ORIGIN !== pilotAdmin ||
      env.RENDER_EXTERNAL_URL !== pilotApi || env.PILOT_API_ORIGIN !== pilotApi ||
      !env.FIREBASE_SERVICE_ACCOUNT_PATH || env.FIREBASE_PRIVATE_KEY || env.FIREBASE_CLIENT_EMAIL ||
      env.GOOGLE_APPLICATION_CREDENTIALS || env.FIREBASE_CONFIG ||
      (env.PILOT_FCM_ENABLED && !['true', 'false'].includes(env.PILOT_FCM_ENABLED)) ||
      (env.PILOT_GPS_ENABLED && !['true', 'false'].includes(env.PILOT_GPS_ENABLED)) ||
      [env.GCLOUD_PROJECT, env.GOOGLE_CLOUD_PROJECT].some(value => value && value !== pilotProject) ||
      (env.PILOT_FCM_ENABLED === 'true' && (!env.PILOT_STUDENT_UID || !env.PILOT_INSTALLATION_ID ||
        !/^[a-f0-9]{64}$/.test(env.PILOT_DEVICE_SHA256 ?? ''))) ||
      Object.keys(env).some(k => k.includes('EMULATOR') && env[k])) throw invalid();
  return true;
}

export function pilotCredential(path: string) {
  try {
    const account = JSON.parse(readFileSync(path, 'utf8'));
    if (account.type === 'service_account' && account.project_id === pilotProject &&
        account.client_email === 'campus-pilot@' + pilotProject + '.iam.gserviceaccount.com' &&
        typeof account.private_key === 'string' && account.private_key.length > 0) {
      return { projectId: pilotProject, clientEmail: account.client_email as string, privateKey: account.private_key as string };
    }
  } catch { /* never disclose file contents or parser input */ }
  throw invalid();
}

export const staging = validatePilot(process.env);
export function pilotMember(uid: string, profile: { role?: string; pilot?: boolean; email?: string; status?: string } | undefined,
                            email: string | undefined) {
  return !!profile && profile.pilot === true && profile.status === 'active' &&
    ['driver', 'student', 'admin'].includes(profile.role ?? '') && /^[a-zA-Z0-9_-]{1,128}$/.test(uid) &&
    !!email && /^[a-z0-9._+-]+@example\.test$/i.test(email) && profile.email === email;
}

export function safetyRequest(method: string, path: string) {
  return (method === 'POST' && /^\/api\/v1\/driver\/trips\/[\w-]+\/(end|emergency-stop)$/.test(path)) ||
    (method === 'DELETE' && /^\/api\/v1\/me\/notification-devices\/[\w-]+$/.test(path));
}

export function secureRequest(req: Pick<Request, 'headers'>) {
  // Single trusted Render ingress. Do not accept a forwarded host as the authority.
  return req.headers.host === new URL(pilotApi).host && req.headers['x-forwarded-proto'] === 'https' &&
    (!req.headers.origin || req.headers.origin === pilotAdmin);
}
