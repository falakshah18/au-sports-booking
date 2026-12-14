import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_EXPIRED_EVENT } from './client';
import { signInWithGoogle } from './endpoints';

describe('signInWithGoogle', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    fetchMock.mockReset();
  });

  it('posts { id_token } and a refused sign-in does not report an ended session', async () => {
    const listener = vi.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, listener);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error_code: 'UNAUTHENTICATED',
          message: "Your Google sign-in didn't work. Please try again.",
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(signInWithGoogle('google-id-token')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHENTICATED',
    });

    expect(listener).not.toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/auth/google');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ id_token: 'google-id-token' }));
    window.removeEventListener(SESSION_EXPIRED_EVENT, listener);
  });
});

describe('history export URL (#90)', () => {
  it('keeps the filters, drops paging and sets the format', async () => {
    const { historyExportUrl } = await import('./endpoints');
    const url = new URL(
      historyExportUrl(
        {
          q: 'पटेल',
          outcome: 'no_show',
          venue_id: 3,
          from_date: '2026-12-01',
          page: 4,
          page_size: 25,
        },
        'xlsx',
      ),
      'http://x',
    );
    expect(url.pathname).toMatch(/\/admin\/bookings\/history$/);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      q: 'पटेल',
      outcome: 'no_show',
      venue_id: '3',
      from_date: '2026-12-01',
      format: 'xlsx',
    });
  });
});
