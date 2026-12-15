import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, SESSION_EXPIRED_EVENT } from './client';
import {
  createBlock,
  deleteBlock,
  getAdminTerms,
  listBlocks,
  listStaff,
  previewBlockUpdate,
  previewVenueDeactivation,
  publishAdminTerms,
  signInWithGoogle,
  updateBlock,
  updateVenue,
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

  it('asks for the closure preview with ?preview=true and gets { venue, warnings } on save', async () => {
    fetchMock.mockResolvedValueOnce(json({ affected_bookings_count: 3, bookings: [] }));
    await previewVenueDeactivation(4);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/admin/venues/4?preview=true');
    fetchMock.mockResolvedValueOnce(json({ venue: { id: 4, is_active: false }, warnings: [] }));
    await expect(updateVenue(4, { is_active: false })).resolves.toMatchObject({
      venue: { is_active: false },
    });
  });

  it('reads the rules & regulations and publishes a full list of rules', async () => {
    const terms = {
      version: '2026-12-15',
      rules: ['A.'],
      published_at: null,
      published_by_name: null,
    };
    fetchMock.mockResolvedValueOnce(json(terms));
    await expect(getAdminTerms()).resolves.toEqual(terms);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/admin/terms');
    fetchMock.mockResolvedValueOnce(json(terms, 201));
    await publishAdminTerms(['A.']);
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/v1/admin/terms');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ rules: ['A.'] });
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
