import { cn } from '@/lib/cn';

export const WORDMARK_TEXT = 'AU Sports Booking';

export interface WordmarkProps {
  /**
   * Phone app bars that also show the page title: "AU" is drawn, "Sports Booking" stays in the
   * DOM for screen readers, so the accessible text is "AU Sports Booking" either way.
   */
  compact?: boolean;
  className?: string;
}

/**
 * The text wordmark "AU Sports Booking" (Source Sans 3, 700). The app has no logo: AU's branding
 * office was not asked and the fallback is used (decision of 17 Dec 2026, #107). It inherits the
 * text colour, so it is white on the AU-red bars and stays legible in forced-colours mode.
 */
export function Wordmark({ compact = false, className }: WordmarkProps) {
  return (
    <span
      className={cn(
        'inline-block text-xl leading-none font-bold tracking-tight select-none',
        compact ? 'shrink-0' : 'min-w-0 break-words',
        className,
      )}
    >
      {compact ? (
        <>
          AU<span className="sr-only"> Sports Booking</span>
        </>
      ) : (
        WORDMARK_TEXT
      )}
    </span>
  );
}
