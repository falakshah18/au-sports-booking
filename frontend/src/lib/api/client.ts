import { env } from '@/lib/env';
import type { ApiErrorCode } from './types';

/** Window event fired when any request (except opted-out ones) gets a 401. */
export const SESSION_EXPIRED_EVENT = 'au:session-expired';

/** Error thrown by `apiFetch` for every non-2xx response and for network failures. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details: unknown;

  constructor(status: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isApiError(error: unknown, code?: ApiErrorCode): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code);
}

export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue | readonly (string | number)[]>;

export interface ApiFetchOptions extends Omit<RequestInit, 'body' | 'method'> {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  /** Plain objects are sent as JSON. FormData / Blob / string are sent as-is. */
  body?: unknown;
  /** Appended as a query string; null/undefined values are skipped. */
  query?: QueryParams;
  /** Don't fire the session-expired event on 401 (used by `GET /me`). */
  silent401?: boolean;
}

/** Full URL for an API path: `apiUrl('/slots', { sport_id: 1 })` → `/api/v1/slots?sport_id=1`. */
export function apiUrl(path: string, query?: QueryParams): string {
  const url = `${env.apiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value as readonly (string | number)[]) params.append(key, String(item));
    } else {
      params.append(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

/** Read a cookie value (the CSRF token cookie is deliberately not HttpOnly). */
export function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith(prefix)) continue;
    const value = trimmed.slice(prefix.length);
    try {
      return decodeURIComponent(value);
    } catch {
      // Malformed %-encoding: use the raw value rather than failing every mutation.
      return value;
    }
  }
  return null;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function isPlainBody(body: unknown): boolean {
  return (
    body !== undefined &&
    body !== null &&
    !(body instanceof FormData) &&
    !(body instanceof Blob) &&
    !(body instanceof URLSearchParams) &&
    !(body instanceof ArrayBuffer) &&
    typeof body !== 'string'
  );
}

function fallbackCode(status: number): ApiErrorCode {
  if (status === 401) return 'UNAUTHENTICATED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 422) return 'VALIDATION_ERROR';
  if (status === 429) return 'RATE_LIMITED';
  if (status >= 500) return 'SERVER_ERROR';
  return 'UNKNOWN_ERROR';
}

const FALLBACK_MESSAGE = 'Something went wrong. Please try again.';

/** Turn an error response into an ApiError. Handles the docs' envelope and FastAPI's `detail`. */
export async function parseErrorResponse(response: Response): Promise<ApiError> {
  const { status } = response;
  let payload: unknown = null;
  const text = await response.text().catch(() => '');
  if (text) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = null;
    }
  }

  if (payload && typeof payload === 'object') {
    const body = payload as Record<string, unknown>;
    // Documented envelope: { error_code, message, details? }
    if (typeof body.error_code === 'string') {
      const { error_code, message, details, ...rest } = body;
      return new ApiError(
        status,
        error_code,
        typeof message === 'string' && message ? message : FALLBACK_MESSAGE,
        details ?? (Object.keys(rest).length ? rest : undefined),
      );
    }
    // FastAPI defaults: { detail: "..." } or 422 { detail: [{ loc, msg, type }] }
    if ('detail' in body) {
      const { detail } = body;
      if (Array.isArray(detail)) {
        return new ApiError(status, 'VALIDATION_ERROR', 'Some details are not valid.', detail);
      }
      if (typeof detail === 'string') {
        return new ApiError(status, fallbackCode(status), detail);
      }
    }
  }

  return new ApiError(status, fallbackCode(status), FALLBACK_MESSAGE);
}

/**
 * The one shared fetch wrapper (docs: coding-standards.md).
 * - Prefixes `VITE_API_BASE_URL` (default `/api/v1`), sends cookies (`credentials: 'include'`).
 * - JSON in/out; FormData passes through for uploads.
 * - Adds `X-CSRF-Token` from the `csrf_token` cookie on every non-GET request.
 * - Throws `ApiError { status, code, message, details }` for any non-2xx.
 * - Fires `SESSION_EXPIRED_EVENT` on 401 so the session can clear and redirect to /login.
 */
export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { method = 'GET', body, query, silent401 = false, headers, ...init } = options;
  const finalHeaders = new Headers(headers);
  if (!finalHeaders.has('Accept')) finalHeaders.set('Accept', 'application/json');

  let requestBody: BodyInit | undefined;
  if (isPlainBody(body)) {
    finalHeaders.set('Content-Type', 'application/json');
    requestBody = JSON.stringify(body);
  } else if (body !== undefined && body !== null) {
    requestBody = body as BodyInit;
  }

  if (!SAFE_METHODS.has(method)) {
    const csrf = readCookie('csrf_token');
    if (csrf) finalHeaders.set('X-CSRF-Token', csrf);
  }

  let response: Response;
  try {
    response = await fetch(apiUrl(path, query), {
      ...init,
      method,
      headers: finalHeaders,
      body: requestBody,
      credentials: 'include',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(
      0,
      'NETWORK_ERROR',
      "We couldn't reach the server. Check your connection and try again.",
    );
  }

  if (!response.ok) {
    const apiError = await parseErrorResponse(response);
    if (response.status === 401 && !silent401 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT, { detail: apiError }));
    }
    throw apiError;
  }

  if (response.status === 204) return undefined as T;
  const text = await response.text();
  if (!text) return undefined as T;
  const contentType = response.headers.get('Content-Type') ?? '';
  return (contentType.includes('json') ? JSON.parse(text) : text) as T;
}
