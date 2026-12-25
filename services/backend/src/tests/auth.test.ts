import { Request, Response, NextFunction } from 'express';

// Mock firebase-admin before importing middleware
const mockVerifyIdToken = jest.fn();
const mockDocGet = jest.fn();
const mockDoc = jest.fn(() => ({
  get: mockDocGet,
}));
const mockCollection = jest.fn(() => ({
  doc: mockDoc,
}));

jest.mock('../config/firebase', () => ({
  auth: {
    verifyIdToken: mockVerifyIdToken,
  },
  db: {
    collection: mockCollection,
  },
}));

import { verifyDeviceToken, verifyFirebaseToken } from '../middleware/auth';
import { requireAdmin, requireRole } from '../middleware/rbac';
import { AppError } from '../middleware/errorHandler';
import { deviceTokenHash, provisionedDeviceMode } from '../utils/deviceCredentials';

function createMockContext(headers: Record<string, string> = {}) {
  const req = {
    headers,
    ip: '127.0.0.1',
    user: undefined as any,
    get: jest.fn(),
  } as unknown as Request;

  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  } as unknown as Response;

  const next = jest.fn() as unknown as NextFunction;

  return { req, res, next };
}

describe('GPS legacy credential retirement', () => {
  const original = process.env.GPS_DISABLE_LEGACY_CREDENTIALS;
  const secret = process.env.GPS_DEVICE_SECRET!;

  beforeEach(() => {
    jest.resetAllMocks();
    mockCollection.mockImplementation(() => ({ doc: mockDoc }));
    mockDoc.mockImplementation(() => ({ get: mockDocGet }));
  });

  afterEach(() => {
    if (original === undefined) delete process.env.GPS_DISABLE_LEGACY_CREDENTIALS;
    else process.env.GPS_DISABLE_LEGACY_CREDENTIALS = original;
  });

  it('keeps the shared path available until explicitly retired', async () => {
    delete process.env.GPS_DISABLE_LEGACY_CREDENTIALS;
    const legacy = createMockContext({ 'x-device-token': secret });
    await verifyDeviceToken(legacy.req, legacy.res, legacy.next);
    expect(legacy.next).toHaveBeenCalledWith();
    expect(legacy.req.provisionedDevice).toBeUndefined();

    process.env.GPS_DISABLE_LEGACY_CREDENTIALS = 'true';
    const retired = createMockContext({ 'x-device-token': secret });
    await verifyDeviceToken(retired.req, retired.res, retired.next);
    expect(retired.next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
  });

  it('rejects stored legacy credentials after retirement and preserves provisioned authentication', async () => {
    process.env.GPS_DISABLE_LEGACY_CREDENTIALS = 'true';
    const headers = { 'x-device-id': 'fixture-device', 'x-device-token': 'fixture-device-credential' };
    const legacy = createMockContext(headers);
    const active = { status: 'active', assignedBusId: 'fixture-bus' };
    mockDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ ...active, token: headers['x-device-token'] }) });
    await verifyDeviceToken(legacy.req, legacy.res, legacy.next);
    expect(legacy.next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));

    const provisioned = createMockContext(headers);
    mockDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ ...active, credentialMode: provisionedDeviceMode }) });
    mockDocGet.mockResolvedValueOnce({ get: () => deviceTokenHash(headers['x-device-token']) });
    await verifyDeviceToken(provisioned.req, provisioned.res, provisioned.next);
    expect(provisioned.next).toHaveBeenCalledWith();
    expect(provisioned.req.registeredDeviceBusId).toBe('fixture-bus');
    expect(provisioned.req.provisionedDevice).toBe(true);
  });
});

describe('verifyFirebaseToken Middleware', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects request when Authorization header is missing', async () => {
    const { req, res, next } = createMockContext();

    await verifyFirebaseToken(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as jest.Mock).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(401);
    expect(err.code).toBe('UNAUTHORIZED');
  });

  it('rejects request when Authorization header does not start with Bearer', async () => {
    const { req, res, next } = createMockContext({ authorization: 'Basic 123456' });

    await verifyFirebaseToken(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as jest.Mock).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(401);
  });

  it('rejects request when Bearer token is empty', async () => {
    const { req, res, next } = createMockContext({ authorization: 'Bearer ' });

    await verifyFirebaseToken(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as jest.Mock).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(401);
  });

  it('authenticates user and loads role from Firestore doc', async () => {
    const { req, res, next } = createMockContext({ authorization: 'Bearer valid-token-123' });

    mockVerifyIdToken.mockResolvedValueOnce({
      uid: 'user-123',
      email: 'student@example.com',
    });

    mockDocGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        role: 'student',
        status: 'active',
      }),
    });

    await verifyFirebaseToken(req, res, next);

    expect(mockVerifyIdToken).toHaveBeenCalledWith('valid-token-123');
    expect(mockCollection).toHaveBeenCalledWith('users');
    expect(mockDoc).toHaveBeenCalledWith('user-123');
    expect(req.user).toBeDefined();
    expect(req.user?.uid).toBe('user-123');
    expect(req.user?.role).toBe('student');
    expect(req.user?.email).toBe('student@example.com');
    expect(next).toHaveBeenCalledWith();
  });

  it('does not grant a privileged custom claim without a Firestore profile', async () => {
    const { req, res, next } = createMockContext({ authorization: 'Bearer claim-token-456' });

    mockVerifyIdToken.mockResolvedValueOnce({
      uid: 'user-456',
      email: 'admin@example.com',
      role: 'admin',
    });

    mockDocGet.mockResolvedValueOnce({
      exists: false,
    });

    await verifyFirebaseToken(req, res, next);

    expect(req.user?.role).toBe('student');
    expect(next).toHaveBeenCalledWith();
  });

  it('bounds student read revocation checks and verifies every write', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    mockVerifyIdToken.mockResolvedValue({ uid: 'revocation-window-student', auth_time: 1_799_999_999, exp: 1_800_003_600 });
    mockDocGet.mockResolvedValue({ exists: true, data: () => ({ role: 'student', status: 'active' }) });
    try {
      const read = async (method = 'GET') => {
        const ctx = createMockContext({ authorization: 'Bearer synthetic-revocation-test' });
        ctx.req.method = method;
        await verifyFirebaseToken(ctx.req, ctx.res, ctx.next);
        return ctx;
      };
      expect((await read()).next).toHaveBeenCalledWith();
      expect((await read()).next).toHaveBeenCalledWith();
      expect(mockVerifyIdToken.mock.calls.filter(call => call[1] === true)).toHaveLength(1);
      expect((await read('PATCH')).next).toHaveBeenCalledWith();
      expect(mockVerifyIdToken.mock.calls.filter(call => call[1] === true)).toHaveLength(2);
      clock.mockReturnValue(1_800_000_031_000);
      mockVerifyIdToken.mockImplementation(async (_token, checkRevoked) => {
        if (checkRevoked) throw { code: 'auth/id-token-revoked' };
        return { uid: 'revocation-window-student', auth_time: 1_799_999_999, exp: 1_800_003_600 };
      });
      expect((await read()).next).toHaveBeenCalledWith(expect.objectContaining({ code: 'TOKEN_REVOKED', statusCode: 401 }));
    } finally { clock.mockRestore(); }
  });

  it('fails closed without treating temporary Auth unavailability as revocation', async () => {
    mockVerifyIdToken.mockResolvedValueOnce({ uid: 'temporary-auth-fixture' });
    mockVerifyIdToken.mockRejectedValueOnce({ code: 'auth/internal-error' });
    mockDocGet.mockResolvedValueOnce({ exists: true, data: () => ({ role: 'admin', status: 'active' }) });
    const ctx = createMockContext({ authorization: 'Bearer synthetic-temporary-auth' });
    await verifyFirebaseToken(ctx.req, ctx.res, ctx.next);
    expect(ctx.next).toHaveBeenCalledWith(expect.objectContaining({ code: 'AUTH_UNAVAILABLE', statusCode: 503 }));
    expect(ctx.req.user).toBeUndefined();
  });

  it('rejects user when account status is suspended in Firestore', async () => {
    const { req, res, next } = createMockContext({ authorization: 'Bearer valid-token-suspended' });

    mockVerifyIdToken.mockResolvedValueOnce({
      uid: 'user-suspended',
      email: 'suspended@example.com',
    });

    mockDocGet.mockResolvedValueOnce({
      exists: true,
      data: () => ({
        role: 'student',
        status: 'suspended',
      }),
    });

    await verifyFirebaseToken(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as jest.Mock).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe('ACCOUNT_DISABLED');
  });

  it('handles invalid or expired token from Firebase Auth', async () => {
    const { req, res, next } = createMockContext({ authorization: 'Bearer expired-token' });

    mockVerifyIdToken.mockRejectedValueOnce({
      code: 'auth/id-token-expired',
      message: 'Token has expired',
    });

    await verifyFirebaseToken(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as jest.Mock).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(401);
    expect(err.code).toBe('TOKEN_EXPIRED');
  });
});

describe('requireAdmin and requireRole RBAC Middleware', () => {
  it('calls next with 401 when req.user is undefined', () => {
    const { req, res, next } = createMockContext();

    requireAdmin(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as jest.Mock).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(401);
  });

  it('denies access (403) when user role is student', () => {
    const { req, res, next } = createMockContext();
    req.user = { uid: 'user-1', email: 'stu@example.com', role: 'student', decodedToken: {} as any };

    requireAdmin(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = (next as jest.Mock).mock.calls[0][0];
    expect(err).toBeInstanceOf(AppError);
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe('FORBIDDEN');
  });

  it('allows access when user role is admin', () => {
    const { req, res, next } = createMockContext();
    req.user = { uid: 'admin-1', email: 'admin@example.com', role: 'admin', decodedToken: {} as any };

    requireAdmin(req, res, next);

    expect(next).toHaveBeenCalledWith();
  });

  it('allows access when user role is super_admin', () => {
    const { req, res, next } = createMockContext();
    req.user = { uid: 'super-1', email: 'super@example.com', role: 'super_admin', decodedToken: {} as any };

    requireAdmin(req, res, next);

    expect(next).toHaveBeenCalledWith();
  });
});
