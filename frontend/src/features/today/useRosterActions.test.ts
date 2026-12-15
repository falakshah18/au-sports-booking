import { describe, expect, it } from 'vitest';
import doc from '../../../../docs/04-engineering/error-handling.md?raw';
import { ApiError } from '@/lib/api/client';
import type { KnownApiErrorCode } from '@/lib/api/types';
import {
  UNDO_ALREADY_BOOKED_MESSAGE,
  UNDO_DAY_OVER_MESSAGE,
  UNDO_SLOT_FULL_MESSAGE,
  undoRefusedMessage,
} from './useRosterActions';

/* What staff read when "Undo no-show" is refused (api-design.md UNDO_NO_SHOW, decision G17). */
describe('undoRefusedMessage', () => {
  it('names the spot taken while the game runs (409 SLOT_FULL)', () => {
    const error = new ApiError(409, 'SLOT_FULL', 'raw');
    expect(undoRefusedMessage(error, false)).toBe(UNDO_SLOT_FULL_MESSAGE);
  });

  it('a second spot in the same slot is about the player, not "you" (409 ALREADY_BOOKED_THIS_SLOT)', () => {
    const error = new ApiError(409, 'ALREADY_BOOKED_THIS_SLOT', 'raw');
    expect(undoRefusedMessage(error, false)).toBe(UNDO_ALREADY_BOOKED_MESSAGE);
    expect(UNDO_ALREADY_BOOKED_MESSAGE).not.toMatch(/\byou\b/i);
  });

  it('a court closed or blocked since the no-show (409 SLOT_UNAVAILABLE), with the block reason', () => {
    expect(
      undoRefusedMessage(
        new ApiError(409, 'SLOT_UNAVAILABLE', 'raw', { block_reason: 'Inter-college practice' }),
        false,
      ),
    ).toBe("That time is closed now (Inter-college practice), so the no-show can't be undone.");
    expect(undoRefusedMessage(new ApiError(409, 'SLOT_UNAVAILABLE', 'raw'), false)).toBe(
      "That court is closed now, so the no-show can't be undone.",
    );
    expect(
      undoRefusedMessage(new ApiError(409, 'SLOT_UNAVAILABLE', 'raw', { block_reason: 7 }), false),
    ).toBe("That court is closed now, so the no-show can't be undone.");
  });

  it('INVALID_OVERRIDE after midnight says the day is over; during the day it gives the API reason', () => {
    const access = new ApiError(
      400,
      'INVALID_OVERRIDE',
      "This player can't book any more, so the no-show can't be undone.",
    );
    expect(undoRefusedMessage(access, true)).toBe(UNDO_DAY_OVER_MESSAGE);
    // The issue's sentence for an undo refused after midnight IST of the game's day (#87, G17).
    expect(UNDO_DAY_OVER_MESSAGE).toBe('This no-show can no longer be undone.');
    expect(undoRefusedMessage(access, false)).toBe(
      "This player can't book any more, so the no-show can't be undone.",
    );
    // No sentence from the server: the plain "it changed, refresh" one.
    expect(undoRefusedMessage(new ApiError(400, 'INVALID_OVERRIDE', ''), false)).toMatch(
      /^This booking has already changed/,
    );
  });

  it('an unknown booking (404) and network trouble get the plain sentences', () => {
    expect(undoRefusedMessage(new ApiError(404, 'NOT_FOUND', 'raw'), false)).toBe(
      "We couldn't find that. It may have been cancelled or removed.",
    );
    expect(undoRefusedMessage(new TypeError('Failed to fetch'), false)).not.toBe('');
  });
});

/* The "(undo no-show)" rows of error-handling.md are what staff actually read (#87). */
describe('undo refusals vs error-handling.md', () => {
  const rows = [...doc.matchAll(/^\| `([A-Z_]+)` \(undo no-show\) \| "([^"]+)"/gm)].map((m) => ({
    code: m[1] as KnownApiErrorCode,
    sentence: m[2],
  }));

  it('documents every refusal the API gives an undo', () => {
    expect(rows.map((r) => r.code).sort()).toEqual([
      'ALREADY_BOOKED_THIS_SLOT',
      'INVALID_OVERRIDE',
      'SLOT_FULL',
      'SLOT_UNAVAILABLE',
    ]);
  });

  it.each(rows.map((r) => [r.code, r.sentence] as const))(
    '%s says the documented sentence (INVALID_OVERRIDE: after midnight)',
    (code, sentence) => {
      expect(undoRefusedMessage(new ApiError(400, code, 'raw server words'), true)).toBe(sentence);
    },
  );
});
