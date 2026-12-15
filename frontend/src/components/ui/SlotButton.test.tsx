import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SlotState } from '@/lib/api/types';
import { labelInNameMismatch } from '@/test/a11y';
import { SlotButton } from './SlotButton';

type Case = {
  state: SlotState;
  selected?: boolean;
  capacity: number;
  spotsLeft: number;
  blockReason?: string;
  name: string;
  disabled: boolean;
};

const CASES: Case[] = [
  {
    state: 'open',
    capacity: 4,
    spotsLeft: 2,
    name: '4:00 PM, 2 left, Court 1, 2 of 4 spots booked',
    disabled: false,
  },
  {
    state: 'last',
    capacity: 4,
    spotsLeft: 1,
    name: '4:00 PM, 1 left, Court 1, last spot',
    disabled: false,
  },
  {
    state: 'full',
    capacity: 4,
    spotsLeft: 0,
    name: '4:00 PM, Full, Court 1, all 4 spots booked',
    disabled: true,
  },
  {
    state: 'mine',
    capacity: 4,
    spotsLeft: 1,
    name: "4:00 PM, You're in, Court 1",
    disabled: false,
  },
  {
    state: 'blocked',
    capacity: 4,
    spotsLeft: 4,
    blockReason: 'Practice',
    name: '4:00 PM, Practice, Court 1, court closed',
    disabled: true,
  },
  {
    state: 'limit',
    capacity: 4,
    spotsLeft: 3,
    name: "4:00 PM, Limit reached, Court 1, you've used your bookings for today",
    disabled: true,
  },
  { state: 'past', capacity: 4, spotsLeft: 3, name: '4:00 PM, Over, Court 1', disabled: true },
  {
    state: 'open',
    selected: true,
    capacity: 4,
    spotsLeft: 2,
    name: '4:00 PM, 2 left, Court 1, selected, 2 of 4 spots booked',
    disabled: false,
  },
  // Whole-court venues (capacity 1) say Available / Booked instead of counts.
  {
    state: 'open',
    capacity: 1,
    spotsLeft: 1,
    name: '4:00 PM, Available, Court 1, whole court',
    disabled: false,
  },
  { state: 'full', capacity: 1, spotsLeft: 0, name: '4:00 PM, Booked, Court 1', disabled: true },
];

describe('SlotButton', () => {
  it.each(CASES)('$state (selected: $selected, capacity $capacity) → "$name"', (c) => {
    render(
      <SlotButton
        state={c.state}
        selected={c.selected}
        time="4:00 PM"
        contextLabel="Court 1"
        capacity={c.capacity}
        spotsLeft={c.spotsLeft}
        blockReason={c.blockReason}
      />,
    );
    const button = screen.getByRole('button', { name: c.name });
    // Unavailable slots stay focusable (aria-disabled, not disabled) so they can be reached.
    expect(button).toBeEnabled();
    if (c.disabled) expect(button).toHaveAttribute('aria-disabled', 'true');
    else expect(button).not.toHaveAttribute('aria-disabled');
  });

  it.each(CASES)(
    '$state (selected: $selected, capacity $capacity): the visible words are in the name (WCAG 2.5.3)',
    (c) => {
      render(
        <SlotButton
          state={c.state}
          selected={c.selected}
          time="4:00 PM"
          contextLabel="Court 1"
          capacity={c.capacity}
          spotsLeft={c.spotsLeft}
          blockReason={c.blockReason}
        />,
      );
      expect(labelInNameMismatch(screen.getByRole('button'))).toBeNull();
    },
  );

  it('always shows words, not just colour', () => {
    render(
      <SlotButton
        state="blocked"
        time="6:00 PM"
        capacity={4}
        spotsLeft={4}
        blockReason="Practice"
      />,
    );
    expect(screen.getByText('Practice')).toBeVisible();
    expect(screen.getByText('6:00 PM')).toBeVisible();
  });

  it('marks selection with aria-pressed and calls onClick for bookable slots', async () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <SlotButton state="open" time="2:00 PM" capacity={4} spotsLeft={3} onClick={onClick} />,
    );
    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(
      <SlotButton
        state="open"
        selected
        time="2:00 PM"
        capacity={4}
        spotsLeft={3}
        onClick={onClick}
      />,
    );
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not offer "last spot" wording unless exactly one spot is left', () => {
    render(<SlotButton state="last" time="2:00 PM" capacity={4} spotsLeft={2} />);
    expect(screen.queryByText(/last spot/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /2 left/ })).toBeInTheDocument();
  });
});
