import { Request, Response, NextFunction } from 'express';
import { auth, db } from '../config/firebase';
import { COLLECTIONS, UserRole, UserStatus } from '@captain-campus/shared_types';
import { AppError } from './errorHandler';
import { deviceTokenHash, gpsCredentialCollection, matchesDeviceHash, provisionedDeviceMode } from '../utils/deviceCredentials';

// Each request verifies its signed JWT. Only successful revocation checks for
// active student reads are shared briefly, without retaining bearer tokens.
const revocationWindowMs = 30_000;
const maxRevocationEntries = 4096;
const checkedSessions = new Map<string, number>();
const pendingChecks = new Map<string, Promise<void>>();

async function verifyRevocation(token: string, decoded: { uid: string; auth_time?: number; exp?: number }, cacheRead: boolean) {
  const key = `${decoded.uid}:${decoded.auth_time}`;
  if (!cacheRead || !Number.isFinite(decoded.auth_time) || !Number.isFinite(decoded.exp)) {
    try { await auth.verifyIdToken(token, true); }
    catch (error) { checkedSessions.delete(key); throw error; }
    return;
  }
  const now = Date.now();
  const checked = checkedSessions.get(key);
  if (checked !== undefined && checked > now) return;
  checkedSessions.delete(key);
  const pending = pendingChecks.get(key);
  if (pending) return pending;
  const check = (async () => {
    await auth.verifyIdToken(token, true);
    // Expiry is anchored before the external check, never extended by a cache hit.
    const expiresAt = Math.min(now + revocationWindowMs, decoded.exp! * 1000);
    if (expiresAt > Date.now()) {
      if (checkedSessions.size >= maxRevocationEntries) checkedSessions.delete(checkedSessions.keys().next().value!);
      checkedSessions.set(key, expiresAt);
    }
  })();
  if (pendingChecks.size < maxRevocationEntries) pendingChecks.set(key, check);
  try { await check; } finally { if (pendingChecks.get(key) === check) pendingChecks.delete(key); }
}

/**
 * Verifies Firebase ID Token in Authorization header (Bearer <token>).
 * Fetches user profile from Firestore to attach role.
 */
export async function verifyFirebaseToken(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next(
      new AppError('Authorization header missing or invalid format (Bearer token required)', 401, 'UNAUTHORIZED')
    );
  }

  const token = authHeader.split('Bearer ')[1]?.trim();
  if (!token) {
    return next(new AppError('Bearer token is empty', 401, 'UNAUTHORIZED'));
  }

  try {
    // Verify ID Token with Firebase Auth
    const decodedToken = await auth.verifyIdToken(token);
    const uid = decodedToken.uid;

    // Fetch user doc from Firestore
    const userDocRef = db.collection(COLLECTIONS.USERS).doc(uid);
    const userDocSnap = await userDocRef.get();

    let role: UserRole | undefined;

    if (userDocSnap.exists) {
      const userData = userDocSnap.data();
      const status: UserStatus = userData?.status || 'active';
      if (typeof userData?.sessionRevokedAt === 'number' && decodedToken.auth_time <= userData.sessionRevokedAt) {
        return next(new AppError('Firebase ID token has been revoked', 401, 'TOKEN_REVOKED'));
      }

      // Check if user is disabled / suspended
      if (status !== 'active') {
        return next(
          new AppError('Your account has been suspended or deactivated', 403, 'ACCOUNT_DISABLED')
        );
      }

      role = userData?.role as UserRole;
    } else {
      // Missing profiles are permitted for student registration only as an
      // unprivileged identity. A stale custom claim cannot grant admin access.
      role = 'student';
    }

    if (role === 'driver') return next(new AppError('Use the driver API.', 403, 'FORBIDDEN'));

    await verifyRevocation(token, decodedToken, req.method === 'GET' && role === 'student' && userDocSnap.exists);

    req.user = {
      uid,
      email: decodedToken.email,
      role,
      decodedToken,
    };

    return next();
  } catch (error: any) {
    if (error?.code === 'auth/id-token-expired') {
      return next(new AppError('Firebase ID token has expired', 401, 'TOKEN_EXPIRED'));
    }
    if (error?.code === 'auth/id-token-revoked' || error?.code === 'auth/user-not-found') {
      return next(new AppError('Firebase ID token has been revoked', 401, 'TOKEN_REVOKED'));
    }
    if (error?.code === 'auth/user-disabled') {
      return next(new AppError('User account is disabled', 403, 'ACCOUNT_DISABLED'));
    }
    if (['auth/internal-error', 'auth/network-request-failed', 'auth/too-many-requests', 'app/network-error'].includes(error?.code) ||
        [4, 8, 13, 14].includes(error?.code)) {
      return next(new AppError('Authentication service temporarily unavailable.', 503, 'AUTH_UNAVAILABLE'));
    }
    return next(new AppError('Invalid authentication token', 401, 'INVALID_TOKEN'));
  }
}

/**
 * Optional authentication middleware:
 * If Bearer token is provided, validates it and sets req.user.
 * If not provided or invalid, proceeds with req.user undefined.
 */
export async function optionalAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return next();
  }

  const token = authHeader.split('Bearer ')[1]?.trim();
  if (!token) {
    return next();
  }

  try {
    const decodedToken = await auth.verifyIdToken(token);
    const uid = decodedToken.uid;

    const userDocSnap = await db.collection(COLLECTIONS.USERS).doc(uid).get();
    let role: UserRole | undefined;

    if (userDocSnap.exists) {
      const userData = userDocSnap.data();
      if ((userData?.status ?? 'active') !== 'active') return next();
      if (typeof userData?.sessionRevokedAt === 'number' && decodedToken.auth_time <= userData.sessionRevokedAt) return next();
      role = userData?.role as UserRole;
    } else {
      role = 'student';
    }

    if (role === 'driver') return next();
    await verifyRevocation(token, decodedToken, role === 'student' && userDocSnap.exists);

    req.user = {
      uid,
      email: decodedToken.email,
      role,
      decodedToken,
    };
  } catch {
    // Discard invalid token for optional auth, leave req.user empty
    req.user = undefined;
  }

  return next();
}

/**
 * Device authentication middleware for GPS telemetry ingestion.
 * Validates X-Device-Token header against GPS_DEVICE_SECRET or Firestore device registry.
 */
export async function verifyDeviceToken(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const deviceToken = req.headers['x-device-token'] || req.headers['x-api-key'];
  const deviceIdHeader = req.headers['x-device-id'];

  if (typeof deviceToken !== 'string' || !deviceToken) {
    return next(new AppError('Device authorization token missing (X-Device-Token header)', 401, 'UNAUTHORIZED_DEVICE'));
  }

  const legacyEnabled = process.env.GPS_DISABLE_LEGACY_CREDENTIALS !== 'true';
  const configuredSecret = legacyEnabled ? process.env.GPS_DEVICE_SECRET : undefined;
  const shared = !!configuredSecret && matchesDeviceHash(deviceToken, deviceTokenHash(configuredSecret));

  if (shared && !deviceIdHeader) {
    req.deviceId = 'device_secret_auth';
    return next();
  }

  if (typeof deviceIdHeader === 'string' && deviceIdHeader !== 'device_secret_auth' &&
      /^[A-Za-z0-9_-]{1,256}$/.test(deviceIdHeader)) {
    try {
      const deviceDoc = await db.collection(COLLECTIONS.GPS_DEVICES).doc(deviceIdHeader).get();
      if (deviceDoc.exists) {
        const data = deviceDoc.data();
        const provisioned = data?.credentialMode === provisionedDeviceMode;
        const hash = provisioned
          ? (await db.collection(gpsCredentialCollection).doc(deviceIdHeader).get()).get('tokenHash')
          : undefined;
        const legacyToken = data?.token;
        const validToken = provisioned
          ? matchesDeviceHash(deviceToken, hash)
          : shared || (legacyEnabled && typeof legacyToken === 'string' &&
            matchesDeviceHash(deviceToken, deviceTokenHash(legacyToken)));
        if (validToken && data?.status === 'active' && typeof data.assignedBusId === 'string' && data.assignedBusId) {
          req.deviceId = deviceIdHeader;
          req.registeredDeviceBusId = data.assignedBusId;
          req.provisionedDevice = provisioned;
          req.simulationDevice = data.deviceType === 'simulator';
          req.registeredDeviceType = data.deviceType;
          req.registeredDeviceLastSeenAt = typeof data.lastSeenAt === 'number' ? data.lastSeenAt : 0;
          return next();
        }
      } else if (shared) {
        req.deviceId = deviceIdHeader;
        return next();
      }
    } catch {
      // Continue to error return
    }
  }

  return next(new AppError('Invalid device token or unauthorized GPS device', 401, 'INVALID_DEVICE_TOKEN'));
}
