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

describe('history spreadsheet download (#90, #233)', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => vi.stubGlobal('fetch', fetchMock));
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  const jsonError = (status: number, error_code: string, message = 'x') =>
    new Response(JSON.stringify({ error_code, message }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  it('returns the file and the server filename, with the filters and no paging', async () => {
    const { downloadHistoryExport } = await import('./endpoints');
    fetchMock.mockResolvedValueOnce(
      new Response('\ufeffBooking ID,Date\n', {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="au-sports-history_2026-12-01_end.csv"',
        },
      }),
    );
    const file = await downloadHistoryExport({ outcome: 'played', page: 3, page_size: 25 }, 'csv');
    expect(file.filename).toBe('au-sports-history_2026-12-01_end.csv');
    expect(await file.blob.text()).toContain('Booking ID,Date');
    const url = new URL(fetchMock.mock.calls[0][0] as string, 'http://x');
    expect(Object.fromEntries(url.searchParams)).toEqual({ outcome: 'played', format: 'csv' });
    expect(fetchMock.mock.calls[0][1]?.credentials).toBe('include');
  });

  it('signs the user out on a 401, like every other request', async () => {
    const { downloadHistoryExport } = await import('./endpoints');
    const expired = vi.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, expired);
    fetchMock.mockResolvedValueOnce(jsonError(401, 'UNAUTHENTICATED'));
    await expect(downloadHistoryExport({}, 'xlsx')).rejects.toMatchObject({ status: 401 });
    expect(expired).toHaveBeenCalledTimes(1);
    window.removeEventListener(SESSION_EXPIRED_EVENT, expired);
  });

  it('reports a lost role (403 FORBIDDEN_ROLE) so the session can react', async () => {
    const { downloadHistoryExport } = await import('./endpoints');
    const { ACCESS_DENIED_EVENT } = await import('./client');
    const denied = vi.fn();
    window.addEventListener(ACCESS_DENIED_EVENT, denied);
    fetchMock.mockResolvedValueOnce(jsonError(403, 'FORBIDDEN_ROLE'));
    await expect(downloadHistoryExport({}, 'csv')).rejects.toMatchObject({
      code: 'FORBIDDEN_ROLE',
    });
    expect(denied).toHaveBeenCalledTimes(1);
    window.removeEventListener(ACCESS_DENIED_EVENT, denied);
  });

  it('turns a dropped connection into the plain network error', async () => {
    const { downloadHistoryExport } = await import('./endpoints');
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(downloadHistoryExport({}, 'csv')).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
  });

  it('falls back to a sensible filename when the server sends none', async () => {
    const { downloadHistoryExport } = await import('./endpoints');
    fetchMock.mockResolvedValueOnce(new Response('x'));
    expect((await downloadHistoryExport({}, 'xlsx')).filename).toBe('au-sports-history.xlsx');
  });
});

describe('download filenames (attacks)', () => {
  it('reads plain and RFC 5987 names, and never lets a header pick a folder', async () => {
    const { filenameFromDisposition } = await import('./client');
    expect(filenameFromDisposition('attachment; filename="au-sports-history_start_end.csv"')).toBe(
      'au-sports-history_start_end.csv',
    );
    expect(
      filenameFromDisposition(
        "attachment; filename*=UTF-8''%E0%A4%AA%E0%A4%9F%E0%A5%87%E0%A4%B2.csv",
      ),
    ).toBe('पटेल.csv');
    expect(filenameFromDisposition('attachment; filename="../../etc/passwd"')).toBe('passwd');
    expect(filenameFromDisposition('attachment; filename="C:\\\\Windows\\\\evil.xlsx"')).toBe(
      'evil.xlsx',
    );
    expect(filenameFromDisposition('attachment; filename=plain.csv')).toBe('plain.csv');
    expect(filenameFromDisposition("attachment; filename*=UTF-8''%E0%A4")).toBe(null);
    expect(filenameFromDisposition('attachment')).toBe(null);
    expect(filenameFromDisposition(null)).toBe(null);
  });
});

describe('history query injection (attacks)', () => {
  it('sends a search with &, = and # as one literal q, never as extra params', async () => {
    const { historyExportUrl } = await import('./endpoints');
    const url = new URL(
      historyExportUrl({ q: 'a&format=json&user_id=x#frag', page: 2 }, 'csv'),
      'http://x',
    );
    expect(url.searchParams.getAll('q')).toEqual(['a&format=json&user_id=x#frag']);
    expect(url.searchParams.getAll('format')).toEqual(['csv']);
    expect(url.searchParams.has('user_id')).toBe(false);
    expect(url.searchParams.has('page')).toBe(false);
    expect(url.hash).toBe('');
  });
});
