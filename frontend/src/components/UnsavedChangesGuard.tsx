import { useEffect, useRef } from 'react';
import { NavigationType, useBlocker } from 'react-router';
import { ConfirmDialog } from '@/components/ui';

export interface UnsavedChangesGuardProps {
  /** There are edits that are not saved. */
  when: boolean;
  /** What would be lost, after "Your changes to": "the booking rules". */
  what: string;
  /** The person chose to leave: drop any kept copy of the draft. */
  onLeave?: () => void;
  /**
   * `false`: only closing or reloading the tab asks. For an editor that could not load while a kept
   * draft waits in this tab's storage: going to another page loses nothing, closing the tab does.
   */
  holdLinks?: boolean;
}

/**
 * Asks before unsaved edits are lost (raters, 22 Dec 2026: Back, an edge swipe or a sidebar link
 * dropped a Booking rules, Rules or Privacy draft without a word).
 *
 * - In-app navigation to another page (a link, Back, Forward) is held with React Router's
 *   `useBlocker` and a "Leave without saving?" confirmation. A change of query on the same page
 *   is not held.
 * - Closing or reloading the tab gets the browser's own prompt (`beforeunload`).
 * - Going to `/login` is never held: that is the session ending (useSessionEvents replaces the
 *   page with `/login?next=…`). The page keeps its draft in sessionStorage (`useSessionDraft`),
 *   so it is still there after signing in again.
 * - No redirect is held (a `replace` navigation): the app's own moves, such as going home after
 *   a 403 FORBIDDEN_ROLE when a Super admin was made an Admin mid-edit. Links and Back push or
 *   pop, so they are still held.
 */
export function UnsavedChangesGuard({
  when,
  what,
  onLeave,
  holdLinks = true,
}: UnsavedChangesGuardProps) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation, historyAction }) =>
      when &&
      holdLinks &&
      historyAction !== NavigationType.Replace &&
      currentLocation.pathname !== nextLocation.pathname &&
      nextLocation.pathname !== '/login',
  );

  useEffect(() => {
    if (!when) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      // Older engines show the prompt only when returnValue is set.
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [when]);

  // proceed() once per held navigation. "Leave without saving" drops the draft (onLeave), so
  // `when` turns false while the router is already proceeding; a render with the old, still
  // "blocked" snapshot then called proceed() again and React Router threw "Invalid blocker state
  // transition" during render (23 Dec 2026).
  const proceeded = useRef(false);
  useEffect(() => {
    if (blocker.state === 'unblocked') proceeded.current = false;
  }, [blocker.state]);
  function proceed() {
    if (proceeded.current || blocker.state !== 'blocked') return;
    proceeded.current = true;
    blocker.proceed();
  }

  // Saved or discarded meanwhile: nothing left to lose, so let the navigation go.
  useEffect(() => {
    if (blocker.state === 'blocked' && !when) proceed();
  });

  return (
    <ConfirmDialog
      open={blocker.state === 'blocked'}
      title="Leave without saving?"
      body={
        <p className="text-ink">
          Your changes to {what} are not saved. If you leave this page now, they are lost.
        </p>
      }
      confirmLabel="Leave without saving"
      cancelLabel="Keep editing"
      onConfirm={() => {
        // Marked as going before onLeave drops the draft, so the effect above can't go again.
        proceed();
        onLeave?.();
      }}
      onCancel={() => blocker.reset?.()}
    />
  );
}
