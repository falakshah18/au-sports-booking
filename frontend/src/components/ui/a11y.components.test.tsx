import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Checkbox } from './Checkbox';
import { Input } from './Field';
import { Radio, RadioGroup } from './Radio';
import { Sheet } from './Sheet';
import { SlotButton } from './SlotButton';
import { ToastProvider } from './toast/ToastProvider';
import { useToast } from './toast/useToast';

/*
 * WCAG 2.2 AA behaviour of the shared components (#92): errors identified and announced (3.3.1,
 * 4.1.3), toasts that can be read (2.2.1, 4.1.3), unavailable slots still reachable (4.1.2),
 * focus return from sheets (2.4.3).
 */

describe('form errors are tied to their control and announced (3.3.1, 4.1.3)', () => {
  it('a field error is in the control description and announced as an alert', () => {
    render(<Input label="Email" hint="Their AU address" error="Use an AU email address." />);
    const input = screen.getByRole('textbox', { name: 'Email' });
    expect(input).toHaveAccessibleDescription('Their AU address Use an AU email address.');
    expect(input).toBeInvalid();
    expect(screen.getByRole('alert')).toHaveTextContent('Use an AU email address.');
  });

  it('a checkbox error joins its own description, and is announced', () => {
    render(
      <>
        <Checkbox
          label="I agree"
          aria-describedby="extra"
          error="Tick the box to agree before you send your photos."
        />
        <p id="extra">We keep the photos.</p>
      </>,
    );
    const box = screen.getByRole('checkbox', { name: 'I agree' });
    expect(box).toBeInvalid();
    expect(box).toHaveAccessibleDescription(
      'We keep the photos. Tick the box to agree before you send your photos.',
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Tick the box to agree');
  });

  it('a checkbox without an error keeps only its own description', () => {
    render(
      <>
        <Checkbox label="I agree" aria-describedby="extra" />
        <p id="extra">We keep the photos.</p>
      </>,
    );
    expect(screen.getByRole('checkbox')).toHaveAccessibleDescription('We keep the photos.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a radio group error describes the group and each radio, and is announced', () => {
    render(
      <RadioGroup legend="Whose booking?" hint="One player" error="Pick whose booking to cancel.">
        <Radio name="p" value="a" label="Aarav Patel" />
        <Radio name="p" value="b" label="Riya Shah" />
      </RadioGroup>,
    );
    const group = screen.getByRole('group', { name: 'Whose booking?' });
    expect(group).toHaveAccessibleDescription('One player Pick whose booking to cancel.');
    for (const radio of within(group).getAllByRole('radio')) {
      expect(radio).toBeInvalid();
      expect(radio).toHaveAccessibleDescription(/Pick whose booking/);
    }
    expect(screen.getByRole('alert')).toHaveTextContent('Pick whose booking to cancel.');
  });

  it('a radio in a group without an error is not marked invalid', () => {
    render(
      <RadioGroup legend="Role">
        <Radio name="r" value="a" label="View only" aria-describedby="note" />
        <p id="note">Can look, not change</p>
      </RadioGroup>,
    );
    const radio = screen.getByRole('radio', { name: 'View only' });
    expect(radio).not.toBeInvalid();
    expect(radio).toHaveAccessibleDescription('Can look, not change');
    expect(screen.getByRole('group')).not.toHaveAttribute('aria-describedby');
  });
});

function ToastButtons() {
  const toast = useToast();
  return (
    <>
      <button type="button" onClick={() => toast.show({ message: 'Saved.' })}>
        neutral
      </button>
      <button
        type="button"
        onClick={() => toast.show({ message: "We couldn't cancel it.", tone: 'danger' })}
      >
        danger
      </button>
    </>
  );
}

describe('toasts (4.1.3 status messages, 2.2.1 timing)', () => {
  it('puts errors in an assertive region and other messages in a polite one', async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ToastButtons />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'neutral' }));
    await user.click(screen.getByRole('button', { name: 'danger' }));
    const polite = screen.getByText('Saved.').closest('[aria-live]');
    const assertive = screen.getByText("We couldn't cancel it.").closest('[aria-live]');
    expect(polite).toHaveAttribute('aria-live', 'polite');
    expect(assertive).toHaveAttribute('aria-live', 'assertive');
    // Each live region was in the page before its message arrived (or it is not announced).
    expect(screen.getByText("We couldn't cancel it.").closest('[role="alert"]')).toBeNull();
  });

  it('both live regions exist before any toast, so the first message is announced', () => {
    const { container } = render(
      <ToastProvider>
        <p>page</p>
      </ToastProvider>,
    );
    expect(container.querySelector('[aria-live="polite"]')).toBeInTheDocument();
    expect(container.querySelector('[aria-live="assertive"]')).toBeInTheDocument();
  });

  it('an error toast stays until dismissed; a plain one goes after its time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(
      <ToastProvider>
        <ToastButtons />
      </ToastProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'neutral' }));
    await user.click(screen.getByRole('button', { name: 'danger' }));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
    expect(screen.getByText("We couldn't cancel it.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(screen.queryByText("We couldn't cancel it.")).not.toBeInTheDocument();
  });
});

describe('unavailable slots stay reachable and say why (issue #92: aria-disabled)', () => {
  it.each([
    ['full', 0, '2:00 PM, Full, Court 1, all 4 spots booked'],
    ['blocked', 4, '2:00 PM, Practice, Court 1, court closed'],
    ['limit', 4, "2:00 PM, Limit reached, Court 1, you've used your bookings for today"],
    ['past', 4, '2:00 PM, Over, Court 1'],
  ] as const)(
    '%s is focusable, aria-disabled and does nothing on click',
    async (state, left, name) => {
      const onClick = vi.fn();
      const user = userEvent.setup();
      render(
        <SlotButton
          state={state}
          time="2:00 PM"
          contextLabel="Court 1"
          capacity={4}
          spotsLeft={left}
          blockReason={state === 'blocked' ? 'Practice' : null}
          onClick={onClick}
        />,
      );
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).not.toHaveAttribute('disabled');
      await user.tab();
      expect(button).toHaveFocus();
      await user.click(button);
      await user.keyboard('{Enter}');
      expect(onClick).not.toHaveBeenCalled();
    },
  );

  it('a read-only grid (disabled prop) also uses aria-disabled', async () => {
    const onClick = vi.fn();
    const user = userEvent.setup();
    render(
      <SlotButton
        state="open"
        time="2:00 PM"
        capacity={4}
        spotsLeft={2}
        disabled
        onClick={onClick}
      />,
    );
    const button = screen.getByRole('button');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('aria-pressed');
    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('the visible words come first in the name (2.5.3 label in name)', () => {
    render(
      <SlotButton state="last" time="2:00 PM" contextLabel="Court 1" capacity={4} spotsLeft={1} />,
    );
    const button = screen.getByRole('button');
    const visible = (button.textContent ?? '').replace(/\s+/g, ' ').trim();
    // Spoken and matched by axe as one phrase: "2:00 PM 1 left", not "2:00 PM1 left".
    expect(visible).toBe('2:00 PM 1 left');
    expect(button).toHaveAccessibleName('2:00 PM, 1 left, Court 1, last spot');
  });
});

function SheetWithRemovableTrigger() {
  const [open, setOpen] = useState(false);
  const [showTrigger, setShowTrigger] = useState(true);
  return (
    <main id="main" tabIndex={-1}>
      <h1>Page</h1>
      {showTrigger && (
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
      )}
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Remove it?"
        footer={
          <button
            type="button"
            onClick={() => {
              setShowTrigger(false);
              setOpen(false);
            }}
          >
            Remove
          </button>
        }
      />
    </main>
  );
}

describe('sheets return focus (2.4.3)', () => {
  it('to the button that opened them', async () => {
    const user = userEvent.setup();
    render(<SheetWithRemovableTrigger />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });

  it('to the page heading when that button is gone, never to the page body', async () => {
    const user = userEvent.setup();
    render(<SheetWithRemovableTrigger />);
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole('heading', { level: 1, name: 'Page' })).toHaveFocus();
  });
});
