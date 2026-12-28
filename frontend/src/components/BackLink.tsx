import { ChevronLeft } from 'lucide-react';
import { type MouseEvent } from 'react';
import { Link, useNavigate, useNavigationType } from 'react-router';
import { cn } from '@/lib/cn';

export interface BackLinkProps {
  /** Where "Back" goes when there is no page of this app to go back to (opened directly). */
  fallback: string;
  label?: string;
  className?: string;
  /**
   * Always use `fallback`, never the browser's previous entry. For students on the terms page the
   * previous page can be their profile, not the booking page they are on their way to (#386).
   */
  direct?: boolean;
}

/**
 * Whether the browser's previous entry is a page of this app. React Router's browser history keeps
 * its position in `history.state.idx` (0 for the page the app was opened on); a page reached by a
 * link (`PUSH`) always has an app page behind it, which also covers the memory router in tests.
 * A page reached by a redirect (`REPLACE`) on first load has none: going back would leave the app.
 */
function canGoBack(navigationType: string): boolean {
  if (navigationType === 'PUSH') return true;
  const state: unknown = window.history.state;
  const idx = typeof state === 'object' && state !== null ? (state as { idx?: unknown }).idx : 0;
  return typeof idx === 'number' && idx > 0;
}

/**
 * "Back" for pages that can be opened from several places (the terms, the privacy notice; 22 Dec
 * 2026): returns to the page the person came from inside the app, else goes to `fallback`. It is a
 * real link to `fallback`, so it also works opened in a new tab and without JavaScript routing.
 */
export function BackLink({ fallback, label = 'Back', className, direct = false }: BackLinkProps) {
  const navigate = useNavigate();
  const navigationType = useNavigationType();

  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    // A modified click (new tab or window) keeps the link's own behaviour.
    if (direct) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    if (canGoBack(navigationType)) {
      event.preventDefault();
      void navigate(-1);
    }
  };

  return (
    <Link
      to={fallback}
      onClick={onClick}
      className={cn(
        '-ml-1 inline-flex min-h-11 items-center gap-1 rounded-au pr-2 text-[0.9375rem] font-semibold text-au-red hover:underline',
        className,
      )}
    >
      <ChevronLeft aria-hidden="true" size={18} strokeWidth={2} />
      {label}
    </Link>
  );
}
