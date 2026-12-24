import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RadioCard, RadioGroup } from './Radio';

/* Raters, 22 Dec 2026 (forced colours): the check mark was white on white when not chosen, so
   Windows high contrast (which repaints white as text colour) showed a check on both role cards. */
describe('RadioCard', () => {
  it('draws the check mark only on the chosen card, so high contrast cannot show it on both', () => {
    render(
      <RadioGroup legend="Their role">
        <RadioCard name="role" label="Super admin" value="super_admin" checked readOnly />
        <RadioCard name="role" label="Admin" value="admin" checked={false} readOnly />
      </RadioGroup>,
    );
    const mark = (name: string) =>
      screen.getByRole('radio', { name }).closest('label')!.querySelector('svg:last-of-type')!;
    for (const name of ['Super admin', 'Admin']) {
      expect(mark(name).getAttribute('class')).toMatch(/\binvisible\b/);
      expect(mark(name).getAttribute('class')).toMatch(/group-has-\[:checked\]:visible/);
    }
  });

  it('marks the chosen card with a system highlight outline in forced colours', () => {
    render(<RadioCard name="role" label="Admin" value="admin" checked readOnly />);
    const card = screen.getByRole('radio', { name: 'Admin' }).closest('label')!;
    expect(card.className).toMatch(/forced-colors:has-\[:checked\]:outline-\[Highlight\]/);
  });
});
