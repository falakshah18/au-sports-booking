import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ADR-021: the booking goes without a position first; only a `400 LOCATION_REQUIRED` makes the
 * browser ask for one. A module-level flag remembers that, so each test loads a fresh copy.
 */
const input = {
  venue_id: 3,
  start_time: '2026-12-23T18:00:00+05:30',
  end_time: '2026-12-23T19:00:00+05:30',
  companions: 0,
};
const booking = { id: 'b1' };

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const required = () =>
  json({ error_code: 'LOCATION_REQUIRED', message: 'Please allow location.' }, 400);

const fetchMock = vi.fn<typeof fetch>();
const getCurrentPosition = vi.fn();

async function load() {
  vi.resetModules();
  return import('./endpoints');
}

function bodyOf(call: number): Record<string, unknown> {
  return JSON.parse(fetchMock.mock.calls[call][1]?.body as string) as Record<string, unknown>;
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
});

afterEach(() => {
  fetchMock.mockReset();
  getCurrentPosition.mockReset();
  vi.unstubAllGlobals();
});

function reading(latitude: number, longitude: number, accuracy: number) {
  getCurrentPosition.mockImplementation((ok: (p: unknown) => void) =>
    ok({ coords: { latitude, longitude, accuracy } }),
  );
}

describe('createBooking and the campus check', () => {
  it('sends no position and never asks the browser when the server does not need one', async () => {
    const { createBooking } = await load();
    fetchMock.mockResolvedValueOnce(json(booking, 201));
    await expect(createBooking(input)).resolves.toEqual(booking);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bodyOf(0)).toEqual(input);
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it('asks for the position on LOCATION_REQUIRED and sends the booking again with it', async () => {
    const { createBooking } = await load();
    reading(23.0371, 72.553, 12);
    fetchMock.mockResolvedValueOnce(required()).mockResolvedValueOnce(json(booking, 201));
    await expect(createBooking(input)).resolves.toEqual(booking);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(1)).toEqual({ ...input, latitude: 23.0371, longitude: 72.553, accuracy_m: 12 });
  });

  it('sends the position straight away for the next booking of the visit', async () => {
    const { createBooking } = await load();
    reading(23.0371, 72.553, 12);
    fetchMock
      .mockResolvedValueOnce(required())
      .mockResolvedValueOnce(json(booking, 201))
      .mockResolvedValueOnce(json(booking, 201));
    await createBooking(input);
    await createBooking(input);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(2)).toMatchObject({ latitude: 23.0371, longitude: 72.553, accuracy_m: 12 });
  });

  it('passes OUTSIDE_CAMPUS from the server through untouched', async () => {
    const { createBooking } = await load();
    reading(23.0225, 72.5714, 10);
    fetchMock
      .mockResolvedValueOnce(required())
      .mockResolvedValueOnce(json({ error_code: 'OUTSIDE_CAMPUS', message: 'x' }, 403));
    await expect(createBooking(input)).rejects.toMatchObject({ code: 'OUTSIDE_CAMPUS' });
  });

  it('does not retry any other error', async () => {
    const { createBooking } = await load();
    fetchMock.mockResolvedValueOnce(json({ error_code: 'SLOT_FULL', message: 'x' }, 409));
    await expect(createBooking(input)).rejects.toMatchObject({ code: 'SLOT_FULL' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it('says so when the person blocks location, and sends nothing more', async () => {
    const { createBooking } = await load();
    getCurrentPosition.mockImplementation(
      (_ok: unknown, fail: (e: { code: number; PERMISSION_DENIED: number }) => void) =>
        fail({ code: 1, PERMISSION_DENIED: 1 }),
    );
    fetchMock.mockResolvedValueOnce(required());
    await expect(createBooking(input)).rejects.toMatchObject({ code: 'LOCATION_BLOCKED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says so when there is no fix in time', async () => {
    const { createBooking } = await load();
    getCurrentPosition.mockImplementation(
      (_ok: unknown, fail: (e: { code: number; PERMISSION_DENIED: number }) => void) =>
        fail({ code: 3, PERMISSION_DENIED: 1 }),
    );
    fetchMock.mockResolvedValueOnce(required());
    await expect(createBooking(input)).rejects.toMatchObject({ code: 'LOCATION_UNAVAILABLE' });
  });

  it('says so when the device has no geolocation at all', async () => {
    const { createBooking } = await load();
    vi.stubGlobal('navigator', {});
    fetchMock.mockResolvedValueOnce(required());
    await expect(createBooking(input)).rejects.toMatchObject({ code: 'LOCATION_UNAVAILABLE' });
  });

  it('treats a browser that throws instead of calling back as blocked', async () => {
    const { createBooking } = await load();
    getCurrentPosition.mockImplementation(() => {
      throw new Error('SecurityError');
    });
    fetchMock.mockResolvedValueOnce(required());
    await expect(createBooking(input)).rejects.toMatchObject({ code: 'LOCATION_BLOCKED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not send a reading the browser could not make finite', async () => {
    const { createBooking } = await load();
    getCurrentPosition.mockImplementation((ok: (p: unknown) => void) =>
      ok({ coords: { latitude: Number.NaN, longitude: 72.553, accuracy: 12 } }),
    );
    fetchMock.mockResolvedValueOnce(required());
    await expect(createBooking(input)).rejects.toMatchObject({ code: 'LOCATION_UNAVAILABLE' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not remember the requirement when the position read fails', async () => {
    const { createBooking } = await load();
    getCurrentPosition.mockImplementation(
      (_ok: unknown, fail: (e: { code: number; PERMISSION_DENIED: number }) => void) =>
        fail({ code: 1, PERMISSION_DENIED: 1 }),
    );
    fetchMock.mockResolvedValueOnce(required());
    await expect(createBooking(input)).rejects.toMatchObject({ code: 'LOCATION_BLOCKED' });

    getCurrentPosition.mockReset();
    reading(23.0371, 72.553, 12);
    fetchMock.mockResolvedValueOnce(json(booking, 201));
    await expect(createBooking(input)).resolves.toEqual(booking);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodyOf(1)).toEqual(input);
  });

  it('forgets the visit requirement when the session ends', async () => {
    const { createBooking, resetLocationRequirement } = await load();
    reading(23.0371, 72.553, 12);
    fetchMock
      .mockResolvedValueOnce(required())
      .mockResolvedValueOnce(json(booking, 201))
      .mockResolvedValueOnce(json(booking, 201));
    await createBooking(input);
    resetLocationRequirement();
    await createBooking(input);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(bodyOf(2)).toEqual(input);
  });
});
