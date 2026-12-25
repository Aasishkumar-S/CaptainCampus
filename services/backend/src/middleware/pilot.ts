import type { RequestHandler } from 'express';
import { auth, db } from '../config/firebase';
import { pilotMember, secureRequest, safetyRequest } from '../config/pilot';
import { admitPilot, pilotOpen } from '../services/pilotControl';

export const pilotAccess: RequestHandler = async (req, res, next) => {
  const reject = (status: number) => res.status(status).json({ success: false, error: {
    code: 'PILOT_DENIED', message: 'Staging access unavailable.',
  } });
  if (!secureRequest(req)) return void reject(403);
  if (req.method === 'OPTIONS' || (req.method === 'GET' && req.path === '/api/v1/health')) return next();
  const safety = safetyRequest(req.method, req.path);
  if (!safety && req.method === 'POST' &&
      /^\/api\/v1\/driver\/(telemetry\/|trips\/[^/]+\/(?:start|resume)\/?$)/i.test(req.path) &&
      process.env.PILOT_GPS_ENABLED !== 'true') return void reject(403);
  if (!safety && !admitPilot(16_384)) return void reject(503);
  if (/^\/api\/v1\/(telemetry|auth\/register-profile)(\/|$)/i.test(req.path)) return void reject(403);
  try {
    const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if (!bearer) return void reject(401);
    const identity = await auth.verifyIdToken(bearer, true);
    const profile = await db.collection('users').doc(identity.uid).get();
    if (!pilotMember(identity.uid, profile.data(), identity.email) ||
        identity.auth_time <= (profile.get('sessionRevokedAt') ?? 0)) return void reject(403);
    if (!safety && !pilotOpen()) return void reject(503);
  } catch { return void reject(401); }
  // Existing route-specific role, installation and trip checks still run.
  next();
};
