import type { LucideIcon } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import type { LoadFailure } from '@/lib/useLoadFailure';
import { Button } from './Button';
import { lostFocus, useHandFocusOn, type FocusTarget } from './focusHandOff';

export interface TryAgainButtonProps {
  /** The page's useLoadFailure for the query this asks for again. */
  retry: Pick<LoadFailure, 'tryAgain' | 'trying' | 'failures'>;
  /**
   * Where focus goes when the notice (with this button) is gone: the content it refreshed, or the
   * page heading. Left out: the page's main content (its h1).
   */
  focusTarget?: FocusTarget;
  /** Busy while the page loads it again by itself, too (the editors pass `isFetching`). */
  loading?: boolean;
  /**
   * Said in a status line beside the button when a Try again fails again, then "Tried N times."
   * (the staff pages). Left out, nothing is added: the notice says "still" itself.
   */
  failedText?: string;
  leadingIcon?: LucideIcon;
  children?: ReactNode;
}

/**
 * The one "Try again" for a load that failed (review of #354; it replaced the staff pages'
 * RetryButton, the student pages' TryAgainButton and the editors' own buttons, 24 Dec 2026). One
 * request per tap, `loading` while it runs. When it works, the notice goes with this button, and
 * focus moves to `focusTarget` instead of falling to <body>, but only if focus was on the button,
 * or on <body> because of this tap (Safari and Firefox on a Mac do not focus a tapped button); the
 * same happens when the notice goes by itself while the button has focus (a poll, the network
 * back). A notice that goes for another reason while it runs (another sport or day, another page)
 * leaves focus alone. When it fails, the notice stays and focus stays on the button (put back on
 * it if the tap left focus on <body>), and the notice says "still" (useLoadFailure's
 * `failedAgain`) or the status line does.
 */
export function TryAgainButton({
  retry,
  focusTarget,
  loading,
  failedText,
  leadingIcon,
  children = 'Try again',
}: TryAgainButtonProps) {
  // This button's Try again worked: focus on <body> as the notice goes is this tap's doing.
  const worked = useRef(false);
  const { node: button, handOn } = useHandFocusOn<HTMLButtonElement>(
    focusTarget,
    () => worked.current,
  );

  async function press() {
    worked.current = false;
    const fromBody = lostFocus();
    const result = await retry.tryAgain();
    // Null: nothing was sent, or the answer is about another key or a page no longer shown.
    if (!result) return;
    const gone = !button.current?.isConnected;
    if (!result.isError) {
      worked.current = true;
      // Usually the notice goes after this, and the button hands focus on as it goes. The page
      // can hear of the data first: then it has gone already, so hand focus on now.
      if (gone && lostFocus()) handOn();
      return;
    }
    // Failed: back on the button only if the tap left focus on <body>, not if the person moved it.
    if (fromBody && !gone && lostFocus()) button.current?.focus();
  }

  const control = (
    <Button
      ref={button}
      size="sm"
      variant="secondary"
      leadingIcon={leadingIcon}
      loading={retry.trying || Boolean(loading)}
      onClick={() => void press()}
    >
      {children}
    </Button>
  );
  const { failures } = retry;
  // The same shape with or without a status line, so the button is never drawn anew (its focus).
  return (
    <span
      className={
        failedText === undefined ? 'contents' : 'inline-flex flex-wrap items-center gap-x-3 gap-y-1'
      }
    >
      {control}
      {failedText !== undefined && (
        // Always on the page (empty at first), so a new message in it is read out.
        <span role="status" className="text-sm font-semibold">
          {failures > 0 ? `${failedText}${failures > 1 ? ` Tried ${failures} times.` : ''}` : ''}
        </span>
      )}
    </span>
  );
}
