import { cn } from '@/lib/cn';

export const WORDMARK_TEXT = 'AU Sports Booking';

export interface WordmarkProps {
  /**
   * Phone app bars that also show the page title: "AU" is drawn, "Sports Booking" stays in the
   * DOM for screen readers, so the accessible text is "AU Sports Booking" either way.
   */
  compact?: boolean;
  /**
   * 'display': AU Native (student shell): Playfair Display 700 in AU Red, the same face as the
   * "AU Sports" mark on the sign-in photo. Default: Source Sans 3 700 in the inherited colour.
   */
  look?: 'sans' | 'display';
  className?: string;
}

/**
 * The text wordmark "AU Sports Booking" (Source Sans 3, 700). The app has no logo: AU's branding
 * office was not asked and the fallback is used (decision of 17 Dec 2026, #107). It inherits the
 * text colour, so it is white on the AU-red bars and stays legible in forced-colours mode.
 */
export function Wordmark({ compact = false, look = 'sans', className }: WordmarkProps) {
  return (
    <span
      className={cn(
        'inline-block leading-none font-bold select-none',
        look === 'display' ? 'font-display text-[1.3125rem] text-au-red' : 'text-xl tracking-tight',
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
