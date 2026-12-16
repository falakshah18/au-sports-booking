import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SlotState } from '@/lib/api/types';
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
    name: '4:00 PM, Court 1, Free, book the whole court',
    display: 'open',
    disabled: false,
  },
  // `last` can still come from the API type but renders exactly like `open`.
  {
    state: 'last',
    text: 'Free',
    name: '4:00 PM, Court 1, Free, book the whole court',
    display: 'open',
    disabled: false,
  },
  {
    state: 'full',
    text: 'Booked',
    name: '4:00 PM, Court 1, Booked, by someone else',
    display: 'full',
    disabled: true,
  },
  {
    state: 'mine',
    text: 'You booked',
    name: '4:00 PM, Court 1, You booked',
    display: 'mine',
    disabled: false,
  },
  {
    state: 'blocked',
    blockReason: 'Practice',
    text: 'Practice',
    name: '4:00 PM, Court 1, Practice, court closed',
    display: 'blocked',
    disabled: true,
  },
  {
    state: 'blocked',
    text: 'Closed',
    name: '4:00 PM, Court 1, Closed',
    display: 'blocked',
    disabled: true,
  },
  {
    state: 'limit',
    text: 'Limit reached',
    name: "4:00 PM, Court 1, Limit reached, you've used your bookings for today",
    display: 'limit',
    disabled: true,
  },
  {
    state: 'past',
    text: 'Over',
    name: '4:00 PM, Court 1, Over',
    display: 'past',
    disabled: true,
  },
  {
    state: 'open',
    selected: true,
    text: 'Free',
    name: '4:00 PM, Court 1, Free, selected',
    display: 'selected',
    disabled: false,
  },
  {
    state: 'last',
    selected: true,
    text: 'Free',
    name: '4:00 PM, Court 1, Free, selected',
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
    if (c.disabled) expect(button).toBeDisabled();
    else expect(button).toBeEnabled();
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

  it('always shows words, not just colour', () => {
    render(<SlotButton state="blocked" time="6:00 PM" blockReason="Practice" />);
    expect(screen.getByText('Practice')).toBeVisible();
    expect(screen.getByText('6:00 PM')).toBeVisible();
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
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });
});
