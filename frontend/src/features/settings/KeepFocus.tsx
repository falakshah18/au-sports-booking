import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { focusMainContent } from '@/components/ui/useFocusTrap';

/**
 * A part of an editor that can go away while it holds keyboard focus: a banner with Dismiss or
 * Reload, a message focused after a refusal. When it goes, for whatever reason (its own button, or
 * a refetch that made it unnecessary), focus moves to `target` (the page heading) instead of
 * falling to <body> (WCAG 2.4.3; review of #354, round 4). Focus that is somewhere else by then
 * stays there. The same rescue as RetryButton's, for parts that are not a retry.
 */
export function KeepFocus({
  target,
  children,
}: {
  target: () => HTMLElement | null | undefined;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const to = useRef(target);
  useEffect(() => {
    to.current = target;
  });

  // Runs before the part leaves the page (layout cleanup), so it can still see where focus is;
  // the move waits until what replaces it is in.
  useLayoutEffect(() => {
    const node = box.current;
    return () => {
      const active = document.activeElement;
      if (!node || !active || !node.contains(active)) return;
      queueMicrotask(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now.isConnected) return;
        const element = to.current();
        if (element?.isConnected) element.focus();
        else focusMainContent();
      });
    };
  }, []);

  return <div ref={box}>{children}</div>;
}
