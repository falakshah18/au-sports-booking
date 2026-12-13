import { describe, expect, it } from 'vitest';
import { slotIsOver } from './rules';

// The API's is_past (backend app/services/slots.py): over once fewer than walk_in_cutoff_mins
// are left, and always over at its end, even with a cut-off of 0 (13 Dec 2026 attack pass).
describe('slotIsOver (mock copy of the API rule)', () => {
  const end = '2026-12-14T13:00:00+05:30';
  it.each([
    ['12:44:00', 15, false],
    ['12:45:00', 15, false],
    ['12:46:00', 15, true],
    ['12:59:00', 0, false],
    ['13:00:00', 0, true],
    ['13:05:00', 0, true],
  ])('at %s with a %i-minute cut-off: over = %s', (time, cutoff, over) => {
    expect(slotIsOver(`2026-12-14T${time}+05:30`, end, cutoff)).toBe(over);
  });
});
