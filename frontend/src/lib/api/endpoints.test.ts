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
