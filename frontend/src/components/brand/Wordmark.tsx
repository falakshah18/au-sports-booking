import { cn } from '@/lib/cn';

export interface WordmarkProps {
  /** 'light' is white text for the AU-red header; 'ink' is dark text on light backgrounds. */
  tone?: 'light' | 'ink';
  /** 'full' shows "AU Sports Booking"; 'compact' shows "AU" and keeps the full name for screen readers. */
  size?: 'full' | 'compact';
  className?: string;
}

/**
 * The app's text wordmark (#107): "AU Sports Booking" in Source Sans 3 bold. AU's official logo is
 * not used in the app. Plain text, so it scales, translates and is read as written.
 */
export function Wordmark({ tone = 'light', size = 'full', className }: WordmarkProps) {
  const colour = tone === 'light' ? 'text-white' : 'text-ink';
  if (size === 'compact') {
    return (
      <span className={cn('font-sans text-2xl leading-none font-bold', colour, className)}>
        <span aria-hidden="true">AU</span>
        <span className="sr-only">AU Sports Booking</span>
      </span>
    );
  }
  return (
    <span
      className={cn(
        'font-sans text-xl leading-none font-bold whitespace-nowrap select-none',
        colour,
        className,
      )}
    >
      AU Sports Booking
    </span>
  );
}
