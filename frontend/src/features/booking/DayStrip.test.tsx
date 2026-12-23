import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { labelInNameMismatch } from '@/test/a11y';
import { DayStrip } from './DayStrip';

const TODAY = '2026-12-11'; // a Friday

function renderStrip(selected = TODAY, advanceDays = 2) {
  const onSelect = vi.fn();
  render(
    <DayStrip today={TODAY} selected={selected} advanceDays={advanceDays} onSelect={onSelect} />,
  );
  const days = within(screen.getByRole('group', { name: 'Day' })).getAllByRole('button');
  return { days, onSelect };
}

describe('DayStrip', () => {
  it('shows seven days, "Today" first, each named with its date', () => {
    const { days } = renderStrip();
    expect(days).toHaveLength(7);
    expect(days.map((d) => d.getAttribute('data-date'))).toEqual([
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
    ]);
    expect(days[0]).toHaveAccessibleName('Today 11 December');
    expect(days[1]).toHaveAccessibleName('Sat 12 December');
    expect(days[3]).toHaveAccessibleName('Mon 14 December, not open yet');
  });

  it('draws the selected day as an ink chip and marks it pressed', () => {
    const { days } = renderStrip('2026-12-12');
    expect(days[1]).toHaveAttribute('aria-pressed', 'true');
    expect(days[1]).toHaveClass('bg-ink', 'text-white');
    expect(days[0]).toHaveAttribute('aria-pressed', 'false');
    expect(days[0]).not.toHaveClass('bg-ink');
  });

  it('days past the booking window are aria-disabled, focusable and do nothing', async () => {
    const { days, onSelect } = renderStrip();
    const user = userEvent.setup();
    for (const day of days.slice(3)) {
      expect(day).toHaveAttribute('aria-disabled', 'true');
      expect(day).not.toHaveAttribute('aria-pressed');
      expect(day).not.toBeDisabled();
    }
    await user.click(days[5]);
    days[4].focus();
    await user.keyboard('{Enter}');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('picks an open day by click or keyboard, and ignores the day already shown', async () => {
    const { days, onSelect } = renderStrip();
    const user = userEvent.setup();
    await user.click(days[0]);
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(days[2]);
    expect(onSelect).toHaveBeenLastCalledWith('2026-12-13');
    days[1].focus();
    await user.keyboard(' ');
    expect(onSelect).toHaveBeenLastCalledWith('2026-12-12');
  });

  it.each([0, -3])('with a window of %i only today is open', (advanceDays) => {
    const { days } = renderStrip(TODAY, advanceDays);
    expect(days[0]).not.toHaveAttribute('aria-disabled');
    expect(days.slice(1).every((d) => d.getAttribute('aria-disabled') === 'true')).toBe(true);
  });

  it('crosses a month and a year end', () => {
    const onSelect = vi.fn();
    render(
      <DayStrip today="2026-12-29" selected="2026-12-29" advanceDays={6} onSelect={onSelect} />,
    );
    const days = within(screen.getByRole('group', { name: 'Day' })).getAllByRole('button');
    expect(days[3]).toHaveAccessibleName('Fri 1 January');
    expect(days[3]).toHaveAttribute('data-date', '2027-01-01');
  });
});

/*
 * Raters, 22 Dec 2026: Chrome read "Today , 11 December" (a space from the stacked lines), the
 * buttons were 36px wide at 320px and "Today" ran out of its chip at 130% text, and in Windows
 * high contrast the selected day looked like the others.
 */
describe('DayStrip: names, small screens, high contrast', () => {
  it('names each day in one string that starts with the text on screen', () => {
    const { days } = renderStrip();
    expect(days[0]).toHaveAttribute('aria-label', 'Today 11 December');
    expect(days[3]).toHaveAttribute('aria-label', 'Mon 14 December, not open yet');
    // The visible text must be a real prefix of the aria-label (axe checks this): the space
    // between the stacked weekday and number is part of the text, not just a layout gap.
    expect(days[0].textContent).toBe('Today 11');
    expect(days[3].textContent).toBe('Mon 14');
  });

  it('keeps every day at least 44px wide and scrolls the strip instead of squeezing it', () => {
    renderStrip();
    const strip = screen.getByRole('group', { name: 'Day' });
    expect(strip.className).toContain('grid-cols-[repeat(7,minmax(2.75rem,1fr))]');
    expect(strip.parentElement).toHaveClass('overflow-x-auto');
    for (const label of strip.querySelectorAll('span')) {
      if (label.textContent === 'Today') expect(label).toHaveClass('whitespace-nowrap');
    }
  });

  it('marks the selected day with the system highlight in forced colours', () => {
    const { days } = renderStrip('2026-12-12');
    expect(days[1]).toHaveClass('forced-colors:bg-[Highlight]');
    expect(days[0]).not.toHaveClass('forced-colors:bg-[Highlight]');
    // Every day keeps an edge in high contrast (a transparent border becomes visible there).
    for (const day of days) expect(day).toHaveClass('border', 'border-transparent');
  });

  it('greys out the days that are not open yet in forced colours (GrayText), not like buttons', () => {
    const { days } = renderStrip(TODAY, 2);
    const closed = days.filter((day) => day.getAttribute('aria-disabled') === 'true');
    expect(closed.length).toBeGreaterThan(0);
    for (const day of closed) {
      expect(day).toHaveClass('forced-colors:border-[GrayText]');
      for (const span of day.querySelectorAll('span')) {
        expect(span).toHaveClass('forced-colors:text-[GrayText]');
      }
    }
    const open = days.find((day) => !day.hasAttribute('aria-disabled'))!;
    expect(open).not.toHaveClass('forced-colors:border-[GrayText]');
  });
});

/*
 * CI, 23 Dec 2026: axe 4.14 flagged every day button (label-content-name-mismatch, serious). axe
 * joins the two stacked lines with no space ("Fri25"), and that was not a phrase of the name
 * ("Fri, 25 December, not open yet"). The name now starts with exactly the words on the button
 * ("Fri 25 December, not open yet"), and a space between the lines (not drawn: whitespace between
 * flex items is not rendered) keeps the drawn words apart for axe and speech input.
 */
describe('DayStrip: the name starts with the words on the button (WCAG 2.5.3)', () => {
  const shown = (day: HTMLElement) => (day.textContent ?? '').replace(/\s+/g, ' ').trim();

  it.each([
    ['today selected, two days open', TODAY, TODAY, 2],
    ['another day selected', TODAY, '2026-12-12', 2],
    ['only today open', TODAY, TODAY, 0],
    ['every day open', TODAY, '2026-12-17', 6],
    ['across a month and year end', '2026-12-29', '2026-12-31', 3],
  ])('%s: every day button', (_case, today, selected, advanceDays) => {
    render(
      <DayStrip today={today} selected={selected} advanceDays={advanceDays} onSelect={vi.fn()} />,
    );
    const days = within(screen.getByRole('group', { name: 'Day' })).getAllByRole('button');
    expect(days).toHaveLength(7);
    for (const day of days) {
      const name = day.getAttribute('aria-label') ?? '';
      // "Fri 25" is the start of "Fri 25 December, not open yet", word for word.
      expect(shown(day)).toMatch(/^(Today|Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2}$/);
      expect(name.startsWith(`${shown(day)} `)).toBe(true);
      expect(day).toHaveAccessibleName(name);
      // And the way axe reads it in a real browser (spans joined with no space).
      expect(labelInNameMismatch(day)).toBeNull();
    }
  });

  it('names today, an open day and a closed day with no comma after the weekday', () => {
    const { days } = renderStrip();
    expect(days[0]).toHaveAccessibleName('Today 11 December');
    expect(days[1]).toHaveAccessibleName('Sat 12 December');
    expect(days[3]).toHaveAccessibleName('Mon 14 December, not open yet');
  });

  it('the space between the two lines is a plain text node, so nothing new is drawn', () => {
    const { days } = renderStrip();
    for (const day of days) {
      const [label, gap, date] = Array.from(day.childNodes);
      expect(label).toBeInstanceOf(HTMLSpanElement);
      expect(gap.nodeType).toBe(Node.TEXT_NODE);
      expect(gap.textContent).toBe(' ');
      expect(date).toBeInstanceOf(HTMLSpanElement);
    }
  });
});

/*
 * Review of #354 (student-6): the strip scrolls sideways on a 320px screen, and a scroll box clips
 * on every side, so the focus ring (3px, 2px out: 5px past the button) lost its top and bottom,
 * and from 768px the first and last day's outer edge too. The scroller keeps 6px of room on every
 * side, taken back with a negative margin so the strip does not move.
 */
describe('DayStrip: room for the focus ring inside the scroll box', () => {
  function scroller() {
    renderStrip();
    return screen.getByRole('group', { name: 'Day' }).parentElement!;
  }

  it('scrolls sideways (a 320px screen) inside its own box', () => {
    expect(scroller()).toHaveClass('overflow-x-auto');
  });

  it('keeps 6px above and below the days, and the same space around the strip as before', () => {
    const box = scroller();
    expect(box).toHaveClass('py-1.5', '-mb-1.5');
    // 16px above the days as before: 10px of margin plus the 6px of padding.
    expect(box).toHaveClass('mt-2.5');
    expect(box.className).not.toMatch(/(^|\s)mt-4(\s|$)/);
  });

  it('keeps room at the sides on every width (phones 20px, from 768px 6px)', () => {
    const box = scroller();
    expect(box).toHaveClass('-mx-5', 'px-5', 'md:-mx-1.5', 'md:px-1.5');
    expect(box.className).not.toMatch(/md:px-0|md:mx-0/);
  });
});
