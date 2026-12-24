import { type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './Button';
import { focusMainContent } from './useFocusTrap';

export interface RetryButtonProps {
  /** The retry, e.g. a query's `refetch`: resolves with the result. */
  onRetry: () => Promise<{ isError: boolean }>;
  /**
   * Where focus goes when the retry worked and the notice (with this button) is gone: the content
   * it refreshed, or the page heading when left out.
   */
  focusTarget?: () => HTMLElement | null | undefined;
  /** Said and shown when a retry fails again. */
  failedText?: string;
  leadingIcon?: LucideIcon;
  children?: ReactNode;
}

/**
 * "Try again" for a staff page's load-error or "Couldn't refresh" notice (review of #354, round
 * 3). The button goes away with its notice when the retry works: focus then moves to the content
 * it refreshed (or the page heading) instead of falling to <body>, but only if focus was on the
 * button, or on <body> after a tap (a click that does not focus buttons). A retry that fails again
 * says so in a status line next to the button, so it is never silent.
 */
export function RetryButton({
  onRetry,
  focusTarget,
  failedText = "Still couldn't load.",
  leadingIcon,
  children = 'Try again',
}: RetryButtonProps) {
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState(0);
  const button = useRef<HTMLButtonElement>(null);
  const tapped = useRef(false);
  const target = useRef(focusTarget);
  useEffect(() => {
    target.current = focusTarget;
  });

  // Runs before the button leaves the page (layout cleanup), so it can still see whether the
  // button had focus; the move itself waits until the new content is in.
  useLayoutEffect(
    () => () => {
      const active = document.activeElement;
      const hadFocus = active === button.current;
      const lostAfterTap = tapped.current && (!active || active === document.body);
      if (!hadFocus && !lostAfterTap) return;
      queueMicrotask(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now.isConnected) return;
        const element = target.current?.();
        if (element?.isConnected) {
          // Focusable only until focus leaves it: a table or list made focusable for good caught
          // every later click inside it, and the next Tab went back to its start (round 5).
          if (!element.hasAttribute('tabindex')) {
            element.setAttribute('tabindex', '-1');
            element.addEventListener('blur', () => element.removeAttribute('tabindex'), {
              once: true,
            });
          }
          element.focus();
        } else {
          focusMainContent();
        }
      });
    },
    [],
  );

  async function retry() {
    if (busy) return;
    tapped.current = true;
    setBusy(true);
    const result = await onRetry().catch(() => ({ isError: true }));
    setBusy(false);
    if (result.isError) {
      tapped.current = false;
      setFailures((n) => n + 1);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        ref={button}
        size="sm"
        variant="secondary"
        leadingIcon={leadingIcon}
        loading={busy}
        onClick={() => void retry()}
      >
        {children}
      </Button>
      {/* Always on the page (empty at first), so a new message in it is read out. */}
      <span role="status" className="text-sm font-semibold">
        {failures > 0 ? `${failedText}${failures > 1 ? ` Tried ${failures} times.` : ''}` : ''}
      </span>
    </span>
  );
}
