import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button';

/*
 * Raters, 22 Dec 2026 (super admin, all five lenses): a double tap sent writes twice (Remove block,
 * Remove staff, Add sport, Settings Save, Close sport, email Try again), because `loading` only
 * arrives with the render after TanStack's next notification; and a loading button was
 * `disabled`, which threw focus to <body> after every async action (WCAG 2.4.3).
 */
describe('Button while loading', () => {
  it('stays focusable: aria-disabled and aria-busy, never the disabled attribute', () => {
    render(<Button loading>Save changes</Button>);
    const button = screen.getByRole('button', { name: 'Save changes' });
    expect(button).not.toHaveAttribute('disabled');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('ignores clicks, and keeps focus on itself when loading starts', async () => {
    const onClick = vi.fn();
    function Saving() {
      const [loading, setLoading] = useState(false);
      return (
        <Button
          loading={loading}
          onClick={() => {
            onClick();
            setLoading(true);
          }}
        >
          Save changes
        </Button>
      );
    }
    render(<Saving />);
    const button = screen.getByRole('button', { name: 'Save changes' });
    await userEvent.click(button);
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(button);
    await userEvent.keyboard('{Enter}');
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(button).toHaveFocus();
  });

  it('a submit button that is loading does not submit its form again', () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" loading>
          Add sport
        </Button>
      </form>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add sport' }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('a plain disabled button still uses the disabled attribute', () => {
    render(<Button disabled>Publish</Button>);
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
  });
});

describe('Button double tap (a button that can show loading)', () => {
  it('a second tap before `loading` arrives is ignored', () => {
    const onClick = vi.fn();
    render(
      <Button loading={false} onClick={onClick}>
        Remove block
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Remove block' });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('a second tap on a submit button does not submit twice', () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" loading={false}>
          Add sport
        </Button>
      </form>,
    );
    const button = screen.getByRole('button', { name: 'Add sport' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('taps again once the action has finished (loading went on, then off)', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Button loading={false} onClick={onClick}>
        Try again
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Try again' });
    fireEvent.click(button);
    rerender(
      <Button loading onClick={onClick}>
        Try again
      </Button>,
    );
    rerender(
      <Button loading={false} onClick={onClick}>
        Try again
      </Button>,
    );
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  /* TanStack Query delivers isPending and the result on later tasks; with a fast reply (a mock
     API, a refusal) both can land in one render, so `loading` never shows. The latch must not
     then hold a retry for LATCH_MS: TermsGate's "try again after a refusal" tapped at once. */
  function Refused({ onClick, now = false }: { onClick: () => void; now?: boolean }) {
    const [message, setMessage] = useState('');
    return (
      <>
        <Button
          loading={false}
          onClick={() => {
            onClick();
            if (now) setMessage('Fix the date');
            else setTimeout(() => setMessage('Refused'), 0);
          }}
        >
          Agree and continue
        </Button>
        <p>{message}</p>
      </>
    );
  }

  it('frees the button once the action has reported back, even if loading never showed', async () => {
    const onClick = vi.fn();
    render(<Refused onClick={onClick} />);
    const button = screen.getByRole('button', { name: 'Agree and continue' });
    fireEvent.click(button);
    await screen.findByText('Refused');
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  /* After every commit React's scheduler hands the thread back (to paint and take input) and runs
     passive effects on a later task, so a tap can land after the result is on screen but before
     a useEffect has run. The test above flaked that way in CI (#357): its second click came
     between the "Refused" commit and the release, and counted once. */
  it('frees the button in the commit that shows the result, not a task later', async () => {
    const onClick = vi.fn();
    render(<Refused onClick={onClick} />);
    const button = screen.getByRole('button', { name: 'Agree and continue' });
    // A mutation observer runs right after the commit's task, before the scheduler's next one.
    const retried = new Promise<void>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!screen.queryByText('Refused')) return;
        observer.disconnect();
        fireEvent.click(button);
        resolve();
      });
      observer.observe(document.body, { childList: true, characterData: true, subtree: true });
    });
    fireEvent.click(button);
    await screen.findByText('Refused');
    await retried;
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('a render in the same task as the tap (a message shown at once) keeps the latch', () => {
    const onClick = vi.fn();
    render(<Refused onClick={onClick} now />);
    const button = screen.getByRole('button', { name: 'Agree and continue' });
    fireEvent.click(button);
    expect(screen.getByText('Fix the date')).toBeInTheDocument();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('an action that never shows loading (it opened a confirm) can be tapped again shortly', () => {
    vi.useFakeTimers();
    try {
      const onClick = vi.fn();
      render(
        <Button loading={false} onClick={onClick}>
          Change to Super admin
        </Button>,
      );
      const button = screen.getByRole('button', { name: 'Change to Super admin' });
      fireEvent.click(button);
      fireEvent.click(button);
      expect(onClick).toHaveBeenCalledTimes(1);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      fireEvent.click(button);
      expect(onClick).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a field edited after a tap that did not start (a wrong field) frees the button at once', () => {
    const onClick = vi.fn();
    render(
      <>
        <input aria-label="Reason" />
        <Button loading={false} onClick={onClick}>
          Block court
        </Button>
      </>,
    );
    const button = screen.getByRole('button', { name: 'Block court' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason' }), {
      target: { value: 'Fixed' },
    });
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('an edit while the action is loading does not free it', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <>
        <input aria-label="Reason" />
        <Button loading={false} onClick={onClick}>
          Block court
        </Button>
      </>,
    );
    const button = screen.getByRole('button', { name: 'Block court' });
    fireEvent.click(button);
    rerender(
      <>
        <input aria-label="Reason" />
        <Button loading onClick={onClick}>
          Block court
        </Button>
      </>,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Reason' }), {
      target: { value: 'x' },
    });
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('a button with no loading prop is not latched (steppers, toggles)', () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Add a court</Button>);
    const button = screen.getByRole('button', { name: 'Add a court' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});
