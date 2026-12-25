import { Request, Response } from 'express';
import { z } from 'zod';
import { AppError, errorHandler } from '../middleware/errorHandler';

describe('structured API errors', () => {
  const req = { method: 'POST' } as Request;
  const next = jest.fn();
  const response = () => {
    const res = { headersSent: false, json: jest.fn(), status: jest.fn().mockReturnThis() };
    return res;
  };

  it.each([
    [new AppError('Route not found', 404, 'ROUTE_NOT_FOUND'), 404, 'ROUTE_NOT_FOUND'],
    [new AppError('Sign in required', 401, 'UNAUTHORIZED'), 401, 'UNAUTHORIZED'],
    [Object.assign(new SyntaxError('synthetic-private-message'), { status: 400, type: 'entity.parse.failed' }), 400, 'INVALID_JSON'],
    [new Error('synthetic-private-message'), 500, 'INTERNAL_SERVER_ERROR'],
    [new AppError('synthetic-private-message', 500, 'INTERNAL_ERROR', 'synthetic-private-message'), 500, 'INTERNAL_ERROR'],
    [Object.assign(new Error('synthetic-private-message'), { code: 'auth/internal-error' }), 503, 'auth/internal-error'],
    [Object.assign(new Error('synthetic-private-message'), { code: 'auth/id-token-revoked' }), 401, 'auth/id-token-revoked'],
  ])('returns a safe envelope with the expected status', (error, status, code) => {
    const res = response();
    errorHandler(error, req, res as unknown as Response, next);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
      success: false, error: expect.objectContaining({ code, message: expect.any(String) }),
    }));
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('synthetic-private-message');
  });

  it('returns actionable Zod field errors', () => {
    const parsed = z.object({ name: z.string().min(3) }).safeParse({ name: '' });
    if (parsed.success) throw new Error('Expected invalid fixture');
    const res = response();
    errorHandler(parsed.error, req, res as unknown as Response, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error.details).toEqual([
      expect.objectContaining({ field: 'name', rule: 'too_small' }),
    ]);
  });

  it('preserves public validation rule names without reflecting sensitive inputs', () => {
    const parsed = z.object({ email: z.string().email(), status: z.enum(['active', 'inactive']), consent: z.literal(true) })
      .safeParse({ email: 'synthetic-private-value', status: 'invalid', consent: false });
    if (parsed.success) throw new Error('Expected invalid fixture');
    const res = response();
    errorHandler(parsed.error, req, res as unknown as Response, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].error.details).toEqual([
      expect.objectContaining({ field: 'email', rule: 'invalid_string' }),
      expect.objectContaining({ field: 'status', rule: 'invalid_enum_value' }),
      expect.objectContaining({ field: 'consent', rule: 'invalid_literal' }),
    ]);
    expect(JSON.stringify(res.json.mock.calls)).not.toContain('synthetic-private-value');
  });
});
