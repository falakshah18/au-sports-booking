import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiFetch, apiUrl, isApiError, SESSION_EXPIRED_EVENT } from './client';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('apiUrl', () => {
  it('prefixes /api/v1 and skips empty query values', () => {
    expect(apiUrl('/slots', { sport_id: 1, date: undefined, q: '' })).toBe(
      '/api/v1/slots?sport_id=1',
    );
    expect(apiUrl('/admin/users', { status: 'PENDING', ids: ['a', 'b'] })).toBe(
      '/api/v1/admin/users?status=PENDING&ids=a&ids=b',
    );
  });
});

describe('apiFetch', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    document.cookie = 'csrf_token=abc123; path=/';
  });

  afterEach(() => {
    fetchMock.mockReset();
    document.cookie = 'csrf_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  });

  it('returns parsed JSON and sends cookies', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await expect(apiFetch('/me')).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/me');
    expect(init?.credentials).toBe('include');
    expect(new Headers(init?.headers).has('X-CSRF-Token')).toBe(false);
  });

  it('adds X-CSRF-Token from the csrf_token cookie on mutations and sends JSON', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: 'b-1' }, 201));
    await apiFetch('/bookings', { method: 'POST', body: { venue_id: 1 } });
    const init = fetchMock.mock.calls[0][1]!;
    const headers = new Headers(init.headers);
    expect(headers.get('X-CSRF-Token')).toBe('abc123');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(init.body).toBe(JSON.stringify({ venue_id: 1 }));
  });

  it('parses the documented error envelope into ApiError', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        {
          error_code: 'SLOT_FULL',
          message: 'Sorry, that spot just went.',
          details: { venue_id: 1 },
        },
        409,
      ),
    );
    const error = await apiFetch('/bookings', { method: 'POST', body: {} }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 409,
      code: 'SLOT_FULL',
      message: 'Sorry, that spot just went.',
      details: { venue_id: 1 },
    });
    expect(isApiError(error, 'SLOT_FULL')).toBe(true);
    expect(isApiError(error, 'QUOTA_EXCEEDED')).toBe(false);
  });

  it('maps FastAPI 422 validation errors', async () => {
    const detail = [{ loc: ['body', 'venue_id'], msg: 'field required', type: 'missing' }];
    fetchMock.mockResolvedValueOnce(jsonResponse({ detail }, 422));
    await expect(apiFetch('/bookings', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      details: detail,
    });
  });

  it('falls back to a status-based code for non-JSON errors', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(apiFetch('/me')).rejects.toMatchObject({ status: 502, code: 'SERVER_ERROR' });
  });

  it('turns network failures into NETWORK_ERROR', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(apiFetch('/me')).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
  });

  it('dispatches the session-expired event on 401 (unless silenced)', async () => {
    const listener = vi.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, listener);
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error_code: 'UNAUTHENTICATED', message: 'Please sign in.' }, 401),
    );
    await expect(apiFetch('/me/bookings')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(listener).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error_code: 'UNAUTHENTICATED', message: 'Please sign in.' }, 401),
    );
    await expect(apiFetch('/me', { silent401: true })).rejects.toMatchObject({ status: 401 });
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener(SESSION_EXPIRED_EVENT, listener);
  });

  it('returns undefined for 204 No Content', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(apiFetch('/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });
});
