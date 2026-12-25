import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';

/**
 * Custom application error with HTTP status code and application code
 */
export class AppError extends Error {
  public statusCode: number;
  public code: string;
  public details?: unknown;

  constructor(message: string, statusCode = 500, code = 'INTERNAL_ERROR', details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

/**
 * Async handler wrapper to catch unhandled promise rejections in Express routes
 */
export const asyncHandler = (
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) => {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};

/**
 * Unified Express error handling middleware
 */
export const errorHandler = (
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const failure = err as { code?: unknown; status?: number; statusCode?: number; type?: string } | null;

  // 1. AppError
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.statusCode < 500 ? err.message : 'Internal server error occurred',
        ...(err.statusCode < 500 && err.details ? { details: err.details } : {}),
      },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // 2. Zod Validation Error
  if (err instanceof ZodError) {
    const fieldErrors = err.issues.map((e) => ({
      field: e.path.join('.'),
      message: e.message,
      rule: e.code === 'invalid_format' ? 'invalid_string'
        : e.code === 'invalid_value' ? (e.values.length === 1 ? 'invalid_literal' : 'invalid_enum_value')
        : e.code,
    }));

    res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload',
        details: fieldErrors,
      },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // 3. Firebase Auth Errors
  if (typeof failure?.code === 'string' && failure.code.startsWith('auth/')) {
    let statusCode = 401;
    let message = 'Authentication failed';

    switch (failure.code) {
      case 'auth/id-token-expired':
        message = 'Firebase ID token has expired';
        break;
      case 'auth/id-token-revoked':
        message = 'Firebase ID token has been revoked';
        break;
      case 'auth/invalid-id-token':
      case 'auth/argument-error':
        message = 'Invalid authentication token provided';
        break;
      case 'auth/user-not-found':
        message = 'User account not found';
        statusCode = 404;
        break;
      case 'auth/user-disabled':
        message = 'User account is disabled';
        statusCode = 403;
        break;
      case 'auth/internal-error':
      case 'auth/network-request-failed':
      case 'auth/too-many-requests':
        message = 'Authentication service temporarily unavailable';
        statusCode = 503;
        break;
      default:
        break;
    }

    res.status(statusCode).json({
      success: false,
      error: {
        code: failure.code,
        message,
      },
      timestamp: new Date().toISOString(),
    });
    return;
  }

  // 4. Default Unknown Internal Server Error
  const candidateStatus = failure?.status ?? failure?.statusCode ?? 500;
  const statusCode = Number.isInteger(candidateStatus) && candidateStatus >= 400 && candidateStatus <= 599
    ? candidateStatus : 500;
  const malformedJson = failure?.type === 'entity.parse.failed' && statusCode === 400;
  const message = malformedJson ? 'Request body must contain valid JSON'
    : statusCode === 413 ? 'Request body is too large'
    : statusCode < 500 ? 'Request could not be processed' : 'Internal server error occurred';
  if (statusCode >= 500) console.error('[Unhandled API error]', req.method, statusCode);

  res.status(statusCode).json({
    success: false,
    error: {
      code: malformedJson ? 'INVALID_JSON' : statusCode < 500 ? 'REQUEST_ERROR' : 'INTERNAL_SERVER_ERROR',
      message,
    },
    timestamp: new Date().toISOString(),
  });
};
