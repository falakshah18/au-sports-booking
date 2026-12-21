import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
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
    expect(days[0]).toHaveAccessibleName('Today, 11 December');
    expect(days[1]).toHaveAccessibleName('Sat, 12 December');
    expect(days[3]).toHaveAccessibleName('Mon, 14 December, not open yet');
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
    expect(days[3]).toHaveAccessibleName('Fri, 1 January');
    expect(days[3]).toHaveAttribute('data-date', '2027-01-01');
  });
});
