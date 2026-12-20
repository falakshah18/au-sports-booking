import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SlotState } from '@/lib/api/types';
import { labelInNameMismatch } from '@/test/a11y';
import { SlotButton } from './SlotButton';
import { SLOT_STYLES } from './slotStatus';

type Case = {
  state: SlotState;
  selected?: boolean;
  blockReason?: string;
  text: string;
  name: string;
  display: string;
  disabled: boolean;
};

// One booking is the whole court: every state reads as words, never a count of spots.
const CASES: Case[] = [
  {
    state: 'open',
    text: 'Free',
    name: '4:00 PM, Free, Court 1, book the whole court',
    display: 'open',
    disabled: false,
  },
  // `last` can still come from the API type but renders exactly like `open`.
  {
    state: 'last',
    text: 'Free',
    name: '4:00 PM, Free, Court 1, book the whole court',
    display: 'open',
    disabled: false,
  },
  {
    state: 'full',
    text: 'Booked',
    name: '4:00 PM, Booked, Court 1, by someone else',
    display: 'full',
    disabled: true,
  },
  {
    state: 'mine',
    text: 'Yours',
    name: '4:00 PM, Yours, Court 1',
    display: 'mine',
    disabled: false,
  },
  {
    state: 'blocked',
    blockReason: 'Practice',
    text: 'Closed · Practice',
    name: '4:00 PM, Closed · Practice, Court 1',
    display: 'blocked',
    disabled: true,
  },
  {
    state: 'blocked',
    text: 'Closed',
    name: '4:00 PM, Closed, Court 1',
    display: 'blocked',
    disabled: true,
  },
  {
    state: 'limit',
    text: 'Limit reached',
    name: "4:00 PM, Limit reached, Court 1, you've used your bookings for today",
    display: 'limit',
    disabled: true,
  },
  {
    state: 'past',
    text: 'Over',
    name: '4:00 PM, Over, Court 1',
    display: 'past',
    disabled: true,
  },
  {
    state: 'open',
    selected: true,
    text: 'Selected',
    name: '4:00 PM, Selected, Court 1',
    display: 'selected',
    disabled: false,
  },
  {
    state: 'last',
    selected: true,
    text: 'Selected',
    name: '4:00 PM, Selected, Court 1',
    display: 'selected',
    disabled: false,
  },
];

describe('SlotButton', () => {
  it.each(CASES)('$state (selected: $selected) → "$name"', (c) => {
    render(
      <SlotButton
        state={c.state}
        selected={c.selected}
        time="4:00 PM"
        contextLabel="Court 1"
        blockReason={c.blockReason}
      />,
    );
    const button = screen.getByRole('button', { name: c.name });
    // Unavailable slots stay focusable (aria-disabled, not disabled) so they can be reached.
    expect(button).toBeEnabled();
    if (c.disabled) expect(button).toHaveAttribute('aria-disabled', 'true');
    else expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).toHaveAttribute('data-state', c.display);
    expect(button.querySelector('[data-status]')).toHaveTextContent(c.text);
    for (const cls of SLOT_STYLES[c.display as keyof typeof SLOT_STYLES].split(' ')) {
      expect(button).toHaveClass(cls);
    }
  });

  it.each(CASES)('$state never mentions spots, counts or "last"', (c) => {
    render(
      <SlotButton
        state={c.state}
        selected={c.selected}
        time="4:00 PM"
        contextLabel="Court 1"
        blockReason={c.blockReason}
      />,
    );
    const button = screen.getByRole('button');
    const words = `${button.textContent ?? ''} ${button.getAttribute('aria-label') ?? ''}`;
    expect(words).not.toMatch(/spot|left|of \d|last|player|\d+ (booked|free)/i);
  });

  it('renders `last` exactly like `open`', () => {
    const { container: open } = render(<SlotButton state="open" time="2:00 PM" />);
    const { container: last } = render(<SlotButton state="last" time="2:00 PM" />);
    expect(last.innerHTML).toBe(open.innerHTML);
  });

  it.each(CASES)(
    '$state (selected: $selected): the visible words are in the name (WCAG 2.5.3)',
    (c) => {
      render(
        <SlotButton
          state={c.state}
          selected={c.selected}
          time="4:00 PM"
          contextLabel="Court 1"
          blockReason={c.blockReason}
        />,
      );
      expect(labelInNameMismatch(screen.getByRole('button'))).toBeNull();
    },
  );

  it('always shows words, not just colour', () => {
    render(<SlotButton state="blocked" time="6:00 PM" blockReason="Practice" />);
    expect(screen.getByText('Closed · Practice')).toBeVisible();
    expect(screen.getByText('6:00 PM')).toBeVisible();
  });

  // AU Native court cell (SPEC §4.5): the court name over the state in words, one per state.
  it.each([
    {
      state: 'open',
      selected: false,
      words: 'Free',
      name: '7:00 PM, Court 3, Free, book the whole court',
    },
    { state: 'open', selected: true, words: 'Selected', name: '7:00 PM, Court 3, Selected' },
    {
      state: 'full',
      selected: false,
      words: 'Booked',
      name: '7:00 PM, Court 3, Booked, by someone else',
    },
    {
      state: 'blocked',
      selected: false,
      words: 'Closed · Practice',
      name: '7:00 PM, Court 3, Closed · Practice',
    },
    { state: 'mine', selected: false, words: 'Yours', name: '7:00 PM, Court 3, Yours' },
    {
      state: 'limit',
      selected: false,
      words: 'Limit reached',
      name: "7:00 PM, Court 3, Limit reached, you've used your bookings for today",
    },
  ] as const)('court cell: $state (selected: $selected) reads "Court 3 / $words"', (c) => {
    render(
      <SlotButton
        variant="court"
        state={c.state}
        selected={c.selected}
        time="7:00 PM"
        contextLabel="Court 3"
        blockReason={c.state === 'blocked' ? 'Practice' : null}
      />,
    );
    const button = screen.getByRole('button', { name: c.name });
    expect(button).toHaveTextContent(`Court 3 ${c.words}`);
    expect(button.querySelector('[data-status]')).toHaveTextContent(c.words);
    expect(screen.queryByText('7:00 PM')).not.toBeInTheDocument();
    expect(labelInNameMismatch(button)).toBeNull();
    // The selected cell adds a check icon to the word.
    expect(button.querySelector('svg') !== null).toBe(c.selected);
  });

  it('hides the time line when hideTime is set but keeps it in the accessible name', () => {
    render(<SlotButton state="open" time="6:00 PM" hideTime />);
    expect(screen.queryByText('6:00 PM')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^6:00 PM, Free/ })).toBeInTheDocument();
  });

  it('marks selection with aria-pressed and calls onClick for bookable slots', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<SlotButton state="open" time="2:00 PM" onClick={onClick} />);
    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<SlotButton state="open" selected time="2:00 PM" onClick={onClick} />);
    expect(screen.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  });

  it('"mine" stays clickable (opens the booking) without an aria-pressed toggle', async () => {
    const onClick = vi.fn();
    render(<SlotButton state="mine" time="2:00 PM" onClick={onClick} />);
    const button = screen.getByRole('button');
    expect(button).not.toHaveAttribute('aria-pressed');
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('disabled states ignore clicks', async () => {
    const onClick = vi.fn();
    render(<SlotButton state="full" time="2:00 PM" onClick={onClick} />);
    await userEvent.click(screen.getByRole('button'));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('renders a hostile block reason as plain text', () => {
    render(
      <SlotButton state="blocked" time="2:00 PM" blockReason={'<img src=x onerror=alert(1)>'} />,
    );
    expect(screen.getByText('Closed · <img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });
});
