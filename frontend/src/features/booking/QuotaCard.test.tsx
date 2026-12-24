import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { QuotaSummary } from './bookingUtils';
import { QuotaLine } from './QuotaCard';

const summary = (over: Partial<QuotaSummary> = {}): QuotaSummary => ({
  limit: 2,
  remaining: 2,
  scope: 'per_sport',
  usedUp: false,
  ...over,
});

function line(props: Parameters<typeof QuotaLine>[0]) {
  const { container } = render(<QuotaLine {...props} />);
  return container.firstElementChild;
}

describe('QuotaLine', () => {
  it('per sport: "**2** bookings left today", the number in bold ink', () => {
    const p = line({ summary: summary(), when: 'today' });
    expect(p).toHaveTextContent(/^2 bookings left today$/);
    expect(p?.querySelector('b')).toHaveTextContent(/^2$/);
    expect(p?.querySelector('b')).toHaveClass('text-ink');
  });

  it('says another day with its date', () => {
    expect(line({ summary: summary({ remaining: 1 }), when: 'on Sat 12 Dec' })).toHaveTextContent(
      /^1 booking left on Sat 12 Dec$/,
    );
  });

  // Raters, 22 Dec 2026: "1 left today" with 4 bookings that day read as wrong; the limit is per
  // sport, so the line names the sport.
  it('names the sport when it knows it', () => {
    expect(
      line({ summary: summary({ remaining: 1 }), when: 'today', sportName: 'Badminton' }),
    ).toHaveTextContent(/^1 Badminton booking left today$/);
    expect(
      line({
        summary: summary({ remaining: 0, usedUp: true }),
        when: 'today',
        sportName: 'Table tennis',
      })?.textContent,
    ).toBe('Table tennis: limit reached for today');
  });

  it.each([
    [1, 'Once per court today'],
    [3, '3 times per court today'],
  ])('per court with a limit of %i: "%s"', (limit, words) => {
    const p = line({
      summary: summary({ scope: 'per_court', limit, remaining: limit }),
      when: 'today',
    });
    expect(p?.textContent).toBe(words);
  });

  it('at zero: "Limit reached for today" in amber, and the day for another day', () => {
    const today = line({ summary: summary({ remaining: 0, usedUp: true }), when: 'today' });
    expect(today?.textContent).toBe('Limit reached for today');
    expect(today).toHaveClass('text-amber');
    const other = line({
      summary: summary({ remaining: 0, usedUp: true }),
      when: 'on Sat 12 Dec',
    });
    expect(other?.textContent).toBe('Limit reached on Sat 12 Dec');
  });

  it('shows a placeholder while loading, and nothing when the quota is unknown', () => {
    expect(line({ summary: null, when: 'today', loading: true })).not.toBeNull();
    expect(line({ summary: null, when: 'today' })).toBeNull();
  });

  it('never speaks of spots, players or "AU"', () => {
    for (const s of [summary(), summary({ scope: 'per_court' }), summary({ usedUp: true })]) {
      expect(line({ summary: s, when: 'today' })?.textContent).not.toMatch(/spot|player|\bAU\b/i);
    }
  });
});
