import { pilot } from './pilot';
import { auth } from './firebase';

interface FieldError {
  field: string;
  message: string;
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly fields: FieldError[] = []) {
    super(message);
    this.name = 'ApiError';
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function safeMessage(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 300 ||
      /[\r\n]|\[object Object\]|bearer\s+|-----BEGIN|https?:\/\/\S+|(?:token|secret|password|api[_ -]?key)\s*[:=]|\beyJ[\w-]+\./i.test(value)) return;
  return value.trim();
}

export function decodeApiError(status: number, data: unknown): ApiError {
  const payload = record(data);
  const error = record(payload?.error);
  const code = typeof error?.code === 'string' && /^[A-Za-z0-9_/-]{1,64}$/.test(error.code)
    ? error.code : `HTTP_${status}`;
  if (status >= 500) return new ApiError('The server could not complete the request. Try again shortly.', status, code);
  if (status === 401) return new ApiError('Your session could not be verified. Sign in again if the problem continues.', status, code);
  if (status === 403) return new ApiError('You do not have permission to perform this action.', status, code);

  const fields: FieldError[] = [];
  if (Array.isArray(error?.details)) for (const item of error.details) {
    const detail = record(item);
    const field = detail?.field;
    const message = safeMessage(detail?.message);
    if (typeof field === 'string' && /^[a-z0-9_.-]{0,80}$/i.test(field) && message) fields.push({ field, message });
  }
  const message = safeMessage(error?.message) ?? safeMessage(payload?.message) ?? safeMessage(payload?.error)
    ?? (status === 404 ? 'The requested record could not be found.' : 'The request could not be completed.');
  return new ApiError(fields.length
    ? `${message}. ${fields.map(({ field, message }) => field ? `${field}: ${message}` : message).join('; ')}`
    : message, status, code, fields);
}

export async function decodeResponse<T>(response: Response): Promise<T> {
  if (response.status === 204) return {} as T;
  const data: unknown = await response.json().catch(() => undefined);
  if (!response.ok) throw decodeApiError(response.status, data);
  if (record(data)?.success === false) throw decodeApiError(400, data);
  if (record(data)?.success !== true) {
    throw new ApiError('The server returned an unexpected response.', response.status, 'INVALID_RESPONSE');
  }
  return data as T;
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  decode: (response: Response) => Promise<T> = decodeResponse<T>,
): Promise<T> {
  const baseUrl = pilot?.api ?? (import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000/api/v1').replace(/\/$/, '');
  const url = `${baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new ApiError('The request timed out. Check your connection and try again.', 0, 'TIMEOUT'));
      controller.abort();
    }, 15000);
  });

  const send = async () => {
    const headers = new Headers(options.headers);
    headers.set('Content-Type', 'application/json');
    const user = auth.currentUser;
    if (user) {
      try {
        headers.set('Authorization', `Bearer ${await user.getIdToken()}`);
      } catch (error) {
        if (record(error)?.code === 'auth/network-request-failed') {
          throw new ApiError('Could not refresh your session. Check your connection and try again.', 0, 'NETWORK_ERROR');
        }
        throw new ApiError('Your session could not be verified. Sign in again if the problem continues.', 401, 'TOKEN_UNAVAILABLE');
      }
    }
    return decode(await fetch(url, { ...options, ...(pilot ? { redirect: 'error' as const } : {}), headers, signal: controller.signal }));
  };
  try {
    return await Promise.race([timeout, send()]);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('Could not reach the server. Check your connection and try again.', 0, 'NETWORK_ERROR');
  } finally {
    clearTimeout(timer);
  }
}

const exportTypes = {
  csv: 'text/csv',
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function downloadExport(path: string, format: keyof typeof exportTypes) {
  return request(path, { method: 'GET' }, async (response) => {
    if (!response.ok) throw decodeApiError(response.status, await response.json().catch(() => undefined));
    if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== exportTypes[format]) {
      throw new ApiError(`The server did not return a ${format.toUpperCase()} export.`, response.status, 'INVALID_EXPORT');
    }
    const filename = /filename="(captain-campus-(?:students|operations-(?:today|last7|month))-\d{4}-\d{2}-\d{2}\.(csv|pdf|xlsx))"/i.exec(
      response.headers.get('Content-Disposition') ?? '',
    );
    return { file: await response.blob(), filename: filename?.[2].toLowerCase() === format ? filename[1] : undefined };
  });
}

export const apiClient = {
  get: <T>(path: string, headers?: Record<string, string>): Promise<T> =>
    request<T>(path, { method: 'GET', headers }),

  downloadCsv: (path: string) => downloadExport(path, 'csv'),
  downloadPdf: (path: string) => downloadExport(path, 'pdf'),
  downloadXlsx: (path: string) => downloadExport(path, 'xlsx'),

  post: <T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> =>
    request<T>(path, {
      method: 'POST',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),

  patch: <T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> =>
    request<T>(path, {
      method: 'PATCH',
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),

  delete: <T>(path: string, headers?: Record<string, string>): Promise<T> =>
    request<T>(path, { method: 'DELETE', headers }),
};
