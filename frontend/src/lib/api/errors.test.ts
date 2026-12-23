import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './client';
import { getErrorMessage, messageForCode, OFFLINE_MESSAGE, type ErrorContext } from './errors';
import type { KnownApiErrorCode } from './types';

// Read with node:fs, not a `?raw` import: Vite 8.4 refuses `?raw` files outside the frontend on
// some machines ("Denied ID"), and this test only needs the text.
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { readFileSync } = (await import('node:fs')) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const doc = readFileSync(`${cwd}/../docs/04-engineering/error-handling.md`, 'utf8');

/** Codes listed as `- \`401 CODE\`` bullets in error-handling.md. */
const documentedCodes = [...doc.matchAll(/^- `\d{3} ([A-Z_]+)`/gm)].map((m) => m[1]);

/** Rows of the "UI Copy for Errors" table: code, qualifier, first quoted sentence. */
const copyRows = [...doc.matchAll(/^\| `([A-Z_]+)`(?: \(([^)]+)\))? \| "([^"]+)"/gm)].map((m) => ({
  code: m[1] as KnownApiErrorCode,
  qualifier: m[2],
  sentence: m[3],
}));

const CONTEXTS: Record<string, ErrorContext> = {
  'saving a block': { context: 'blockSave' },
};

describe('error copy vs error-handling.md', () => {
  it('parses the doc', () => {
    expect(documentedCodes.length).toBeGreaterThan(25);
    expect(copyRows.length).toBeGreaterThanOrEqual(15);
  });

  it.each(copyRows.map((r) => [`${r.code} ${r.qualifier ?? ''}`.trim(), r] as const))(
    'messageForCode matches the table row for %s',
    (_name, row) => {
      const ctx = CONTEXTS[row.qualifier ?? ''] ?? {};
      expect(messageForCode(row.code, ctx)).toBe(row.sentence);
    },
  );

  it.each(['SLOT_FULL', 'ALREADY_BOOKED_THIS_SLOT'] as const)(
    '%s talks about the court, never a spot (whole-court bookings)',
    (code) => {
      const row = copyRows.find((r) => r.code === code);
      expect(row?.sentence).toBe(messageForCode(code));
      expect(messageForCode(code)).not.toMatch(/spot/i);
    },
  );

  it('the doc has a row for TERMS_NOT_ACCEPTED', () => {
    expect(copyRows.map((r) => r.code)).toContain('TERMS_NOT_ACCEPTED');
    expect(documentedCodes).toContain('TERMS_NOT_ACCEPTED');
  });

  it('retired no-show codes are gone from the doc and have no copy of their own', () => {
    expect(documentedCodes).not.toContain('NO_SHOW_TOO_EARLY');
    expect(copyRows.some((r) => /no-show/i.test(r.qualifier ?? ''))).toBe(false);
    expect(messageForCode('NO_SHOW_TOO_EARLY' as KnownApiErrorCode)).toBe(
      messageForCode('UNKNOWN_ERROR'),
    );
  });

  it.each(documentedCodes)('%s has a sentence (never the raw code)', (code) => {
    const message = messageForCode(code as KnownApiErrorCode);
    expect(message).not.toBe(messageForCode('UNKNOWN_ERROR'));
    expect(message).not.toContain(code);
  });

  it('the backend enum, doc and TS agree (no retired codes)', () => {
    for (const old of ['ALREADY_IN_SLOT', 'STAFF_EXISTS', 'NO_SHOW_UNDO_CLOSED']) {
      expect(documentedCodes).not.toContain(old);
    }
    expect(documentedCodes).toContain('ALREADY_BOOKED_THIS_SLOT');
  });
});

describe('messageForCode contexts', () => {
  it('adds the block reason to SLOT_UNAVAILABLE', () => {
    expect(messageForCode('SLOT_UNAVAILABLE', { blockReason: 'Tournament' })).toBe(
      'This time is closed now. Tournament',
    );
  });
  it('uses the block-save wording when saving a block', () => {
    expect(messageForCode('SLOT_UNAVAILABLE', { context: 'blockSave' })).toBe(
      'This overlaps another block on the same court. Change the time or edit that block.',
    );
  });
  it('asks the student to accept the terms first', () => {
    expect(messageForCode('TERMS_NOT_ACCEPTED')).toBe(
      'Please read and accept the terms and conditions first.',
    );
  });
});

describe('getErrorMessage', () => {
  it('prefers the client sentence for known codes and the server message for unknown ones', () => {
    expect(getErrorMessage(new ApiError(409, 'SLOT_FULL', 'server words'))).toBe(
      'Sorry, someone just booked that court.',
    );
    expect(getErrorMessage(new ApiError(400, 'BRAND_NEW_CODE', 'server words'))).toBe(
      'server words',
    );
  });
  it('ends generic 5xx messages with the first 8 characters of the request id', () => {
    const error = new ApiError(500, 'SERVER_ERROR', 'x', undefined, {
      requestId: 'abcdef0123456789',
    });
    expect(getErrorMessage(error)).toBe(
      'Something went wrong on our side. Please try again. Reference: abcdef01',
    );
    const other = new ApiError(404, 'NOT_FOUND', 'x', undefined, { requestId: 'abcdef0123456789' });
    expect(getErrorMessage(other)).not.toContain('Reference');
  });
  it('has copy for client-side TIMEOUT', () => {
    expect(getErrorMessage(new ApiError(0, 'TIMEOUT', ''))).toBe(
      'This is taking too long. Check your connection and try again.',
    );
  });
});

// Offline, "We couldn't reach the server" sounds like the server is down: say what it is.
describe('offline copy', () => {
  afterEach(() => vi.restoreAllMocks());

  it('says "You\'re offline" for a network error while the device has no network', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    expect(OFFLINE_MESSAGE).toMatch(/^You're offline\./);
    expect(getErrorMessage(new ApiError(0, 'NETWORK_ERROR', 'x'))).toBe(OFFLINE_MESSAGE);
  });

  it('keeps the usual copy online, and for every other code offline', () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    expect(getErrorMessage(new ApiError(0, 'NETWORK_ERROR', 'x'))).toBe(
      messageForCode('NETWORK_ERROR'),
    );
    online.mockReturnValue(false);
    expect(getErrorMessage(new ApiError(429, 'RATE_LIMITED', 'x'))).toBe(
      messageForCode('RATE_LIMITED'),
    );
    expect(getErrorMessage(new ApiError(0, 'TIMEOUT', 'x'))).toBe(messageForCode('TIMEOUT'));
  });
});
