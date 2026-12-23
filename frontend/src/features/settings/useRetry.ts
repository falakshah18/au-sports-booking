import { useState, type MouseEvent, type RefObject } from 'react';

/**
 * A control that had keyboard focus is going away (a banner's Reload or Dismiss, a notice's Try
 * again): put focus on the page heading instead of letting it fall to <body> (WCAG 2.4.3; review
 * of #354, 24 Dec 2026). Focus the person moved elsewhere meanwhile stays where it is.
 */
export function keepFocusOnPage(
  leaving: Element | null | undefined,
  heading: HTMLElement | null,
): void {
  const focused = document.activeElement;
  if (!focused || focused === document.body || leaving?.contains(focused)) heading?.focus();
}

interface Refetchable {
  refetch: () => Promise<{ isSuccess: boolean; errorUpdatedAt: number }>;
  /** When the query last failed (TanStack `errorUpdatedAt`). */
  errorUpdatedAt: number;
}

/**
 * "Try again" for an editor's query, on a notice or an error that goes away when it works (Booking
 * rules, Rules & regulations, Privacy notice; review of #354, 24 Dec 2026):
 * - `retrying` while it runs: pass it as the button's `loading` (one request per tap, the button
 *   keeps focus) and show "Trying again…", so every try is read out;
 * - when it works, focus moves to the page heading if it was on the button (or <body>);
 * - `failedAgain` once it has failed, until the query fails again some other way: say "Still
 *   couldn't …" instead of showing the same words as before.
 * `failed(at)` records a try that failed elsewhere (the "Reload" on a stale message).
 */
export function useRetry(query: Refetchable, heading: RefObject<HTMLElement | null>) {
  const [retrying, setRetrying] = useState(false);
  const [failedAt, setFailedAt] = useState<number | null>(null);

  async function retry(event: MouseEvent<HTMLElement>) {
    const button = event.currentTarget;
    setRetrying(true);
    const fresh = await query.refetch();
    setRetrying(false);
    if (fresh.isSuccess) keepFocusOnPage(button, heading.current);
    else setFailedAt(fresh.errorUpdatedAt);
  }

  return {
    retry,
    retrying,
    failedAgain: failedAt !== null && failedAt === query.errorUpdatedAt,
    failed: setFailedAt,
  };
}
