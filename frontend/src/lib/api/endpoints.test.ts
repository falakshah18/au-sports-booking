import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, SESSION_EXPIRED_EVENT } from './client';
import {
  idCardImageUrl,
  createBlock,
  deleteBlock,
  getAdminTerms,
  listBlocks,
  listStaff,
  previewBlockUpdate,
  publishAdminTerms,
  signInWithGoogle,
  updateBlock,
} from './endpoints';
import { getErrorMessage } from './errors';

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
          outcome: 'cancelled',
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
      outcome: 'cancelled',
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
          'Content-Disposition':
            'attachment; filename="ahmedabad-university-sports-history_from-2026-12-01.csv"',
        },
      }),
    );
    const file = await downloadHistoryExport({ outcome: 'played', page: 3, page_size: 25 }, 'csv');
    expect(file.filename).toBe('ahmedabad-university-sports-history_from-2026-12-01.csv');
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
    expect((await downloadHistoryExport({}, 'xlsx')).filename).toBe(
      'ahmedabad-university-sports-history.xlsx',
    );
  });
});

describe('activity log spreadsheet download', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => vi.stubGlobal('fetch', fetchMock));
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('returns the file and the server filename, with the filters and no paging', async () => {
    const { downloadAuditExport } = await import('./endpoints');
    fetchMock.mockResolvedValueOnce(
      new Response('\ufeffWhen (IST),Who\n', {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition':
            'attachment; filename="ahmedabad-university-sports-activity_from-2026-12-01.csv"',
        },
      }),
    );
    const file = await downloadAuditExport(
      { actor_id: 'u-ravi', q: 'Riya', from_date: '2026-12-01', page: 3, page_size: 25 },
      'csv',
    );
    expect(file.filename).toBe('ahmedabad-university-sports-activity_from-2026-12-01.csv');
    expect(await file.blob.text()).toContain('When (IST),Who');
    const url = new URL(fetchMock.mock.calls[0][0] as string, 'http://x');
    expect(url.pathname).toMatch(/\/admin\/audit-logs$/);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      actor_id: 'u-ravi',
      q: 'Riya',
      from_date: '2026-12-01',
      format: 'csv',
    });
    expect(fetchMock.mock.calls[0][1]?.credentials).toBe('include');
  });

  it('keeps repeated action types, and a search with & and = stays one literal q', async () => {
    const { downloadAuditExport } = await import('./endpoints');
    fetchMock.mockResolvedValueOnce(new Response('x'));
    await downloadAuditExport(
      { action_type: ['SPORT_CREATED', 'SPORT_UPDATED'], q: 'a&format=json&page=2#x' },
      'xlsx',
    );
    const url = new URL(fetchMock.mock.calls[0][0] as string, 'http://x');
    expect(url.searchParams.getAll('action_type')).toEqual(['SPORT_CREATED', 'SPORT_UPDATED']);
    expect(url.searchParams.getAll('q')).toEqual(['a&format=json&page=2#x']);
    expect(url.searchParams.getAll('format')).toEqual(['xlsx']);
    expect(url.searchParams.has('page')).toBe(false);
  });

  it('signs the user out on a 401, like every other request', async () => {
    const { downloadAuditExport } = await import('./endpoints');
    const expired = vi.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, expired);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error_code: 'UNAUTHENTICATED', message: 'x' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await expect(downloadAuditExport({}, 'csv')).rejects.toMatchObject({ status: 401 });
    expect(expired).toHaveBeenCalledTimes(1);
    window.removeEventListener(SESSION_EXPIRED_EVENT, expired);
  });

  it('falls back to a sensible filename when the server sends none', async () => {
    const { downloadAuditExport } = await import('./endpoints');
    fetchMock.mockResolvedValueOnce(new Response('x'));
    expect((await downloadAuditExport({}, 'xlsx')).filename).toBe(
      'ahmedabad-university-sports-activity.xlsx',
    );
  });
});

describe('usage-stats download (F-04: never "AU" alone)', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => vi.stubGlobal('fetch', fetchMock));
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it("keeps the server's name for the file", async () => {
    const { downloadAnalyticsExport } = await import('./endpoints');
    fetchMock.mockResolvedValueOnce(
      new Response('x', {
        headers: {
          'Content-Disposition':
            'attachment; filename="ahmedabad-university-sports-usage-stats_2026-01-01_2026-12-25.csv"',
        },
      }),
    );
    const file = await downloadAnalyticsExport(
      { from_date: '2026-01-01', to_date: '2026-12-25' },
      'csv',
    );
    expect(file.filename).toBe('ahmedabad-university-sports-usage-stats_2026-01-01_2026-12-25.csv');
  });

  it.each(['csv', 'xlsx'] as const)(
    'falls back to ahmedabad-university-sports-usage-stats.%s when the server sends none',
    async (format) => {
      const { downloadAnalyticsExport } = await import('./endpoints');
      fetchMock.mockResolvedValueOnce(new Response('x'));
      const file = await downloadAnalyticsExport(
        { from_date: '2026-01-01', to_date: '2026-12-25' },
        format,
      );
      expect(file.filename).toBe(`ahmedabad-university-sports-usage-stats.${format}`);
    },
  );
});

describe('download filenames (attacks)', () => {
  it('reads plain and RFC 5987 names, and never lets a header pick a folder', async () => {
    const { filenameFromDisposition } = await import('./client');
    expect(
      filenameFromDisposition(
        'attachment; filename="ahmedabad-university-sports-history_all-dates.csv"',
      ),
    ).toBe('ahmedabad-university-sports-history_all-dates.csv');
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

const sentBody = (body: unknown): unknown => JSON.parse(body as string);

describe('staff setup endpoints use the real contract', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    fetchMock.mockReset();
  });

  it('unwraps the { items } lists of blocks and staff', async () => {
    fetchMock.mockResolvedValueOnce(json({ items: [{ id: 'b1' }] }));
    await expect(listBlocks({ from_date: '2026-12-14' })).resolves.toEqual([{ id: 'b1' }]);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/admin/blocks?from_date=2026-12-14');
    fetchMock.mockResolvedValueOnce(json({ items: [{ id: 'u1' }] }));
    await expect(listStaff()).resolves.toEqual([{ id: 'u1' }]);
  });

  it('sends a repeating block as recurrence { weekdays, from_date, to_date }', async () => {
    fetchMock.mockResolvedValueOnce(json({ blocks_created: 12, block_ids: [] }, 201));
    const input = {
      venue_ids: [1],
      start_time: '16:00',
      end_time: '17:00',
      reason: 'Practice',
      recurrence: {
        weekdays: [0, 2, 4] as Array<0 | 2 | 4>,
        from_date: '2026-12-14',
        to_date: '2027-01-10',
      },
    };
    await createBlock(input);
    expect(sentBody(fetchMock.mock.calls[0][1]?.body)).toEqual(input);
  });

  it('previews an edit with confirm=false and saves with confirm=true, scoped', async () => {
    fetchMock.mockResolvedValueOnce(json({ can_update: true }));
    await previewBlockUpdate('b1', { start_time: '17:00' }, 'series');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/admin/blocks/b1?scope=series');
    expect(sentBody(fetchMock.mock.calls[0][1]?.body)).toEqual({
      start_time: '17:00',
      confirm: false,
    });
    fetchMock.mockResolvedValueOnce(json({ blocks_updated: 3 }));
    await updateBlock('b1', { start_time: '17:00' }, 'series');
    expect(sentBody(fetchMock.mock.calls[1][1]?.body)).toMatchObject({ confirm: true });
    fetchMock.mockResolvedValueOnce(json({ deleted_count: 3 }));
    await expect(deleteBlock('b1', 'series')).resolves.toEqual({ deleted_count: 3 });
    expect(fetchMock.mock.calls[2][0]).toBe('/api/v1/admin/blocks/b1?scope=series');
  });

  it('reads the rules & regulations and publishes a full list of rules on a version', async () => {
    const terms = {
      version: '2026-12-15',
      locked_rules: ['Keep the court clean.'],
      rules: ['A.'],
      published_at: null,
      published_by_name: null,
    };
    fetchMock.mockResolvedValueOnce(json(terms));
    await expect(getAdminTerms()).resolves.toEqual(terms);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/admin/terms');
    fetchMock.mockResolvedValueOnce(json(terms, 201));
    await expect(publishAdminTerms(['A.'], '2026-12-15')).resolves.toEqual({
      terms,
      created: true,
    });
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/v1/admin/terms');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({
      rules: ['A.'],
      based_on_version: '2026-12-15',
    });
    // 200: the same rules as now, nothing published.
    fetchMock.mockResolvedValueOnce(json(terms, 200));
    await expect(publishAdminTerms(['A.'], '2026-12-15')).resolves.toEqual({
      terms,
      created: false,
    });
  });

  it('words the staff and block error codes with the documented sentences', () => {
    const err = (status: number, code: string) => new ApiError(status, code, 'server text');
    expect(getErrorMessage(err(409, 'ALREADY_STAFF'))).toBe(
      'This person is already on the staff list.',
    );
    expect(getErrorMessage(err(403, 'DOMAIN_RESTRICTED'))).toBe(
      'Please use an @ahduni.edu.in Google account.',
    );
    expect(getErrorMessage(err(409, 'LAST_SUPER_ADMIN'))).toMatch(/last Super admin/);
    expect(getErrorMessage(err(409, 'SPORT_INACTIVE'))).toMatch(/Open the sport first/);
    expect(getErrorMessage(err(409, 'SLOT_UNAVAILABLE'), { context: 'blockSave' })).toBe(
      'This overlaps another block on the same court. Change the time or edit that block.',
    );
  });
});

describe('ID card photo URL (attacks)', () => {
  it('keeps a hostile user id inside its own path segment', () => {
    const url = idCardImageUrl('../../me?x=1#y', 'front');
    expect(url).toContain('/admin/users/..%2F..%2Fme%3Fx%3D1%23y/id-card/front');
    expect(url).not.toContain('?');
    expect(url).not.toContain('#');
  });

  it('leaves an ordinary id unchanged', () => {
    expect(idCardImageUrl('7f3c-91', 'back')).toMatch(/\/admin\/users\/7f3c-91\/id-card\/back$/);
  });
});
