import type { ReactNode } from 'react';
import { useHandFocusOn, type FocusTarget } from './focusHandOff';

/**
 * A part of a page that can go away while it holds keyboard focus and is not a Try again (that is
 * TryAgainButton): a banner with Dismiss or Reload, a message focused after a refusal, the save
 * bar. When it goes, for whatever reason (its own button, or a refetch that made it unnecessary),
 * focus moves to `focusTarget` (the page heading), or the page's main content when there is none,
 * instead of falling to <body> (WCAG 2.4.3; review of #354, round 4). Focus that is somewhere else
 * by then stays there, and so does focus on the next page when the part goes because the page
 * changed. The same hand-off as TryAgainButton's (focusHandOff.ts): do not wrap a TryAgainButton
 * in it, or this one's target wins over the button's.
 */
export function KeepFocus({
  focusTarget,
  children,
}: {
  focusTarget: FocusTarget;
  children: ReactNode;
}) {
  const { node } = useHandFocusOn<HTMLDivElement>(focusTarget);
  return <div ref={node}>{children}</div>;
}
