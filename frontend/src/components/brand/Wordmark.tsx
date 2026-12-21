import logo from '@/assets/brand/au-logo.png';
import logoReverse from '@/assets/brand/au-logo-reverse.png';
import mark from '@/assets/brand/au-mark.png';
import markReverse from '@/assets/brand/au-mark-reverse.png';
import { cn } from '@/lib/cn';

export const WORDMARK_TEXT = 'Ahmedabad University Sports Booking';

export interface WordmarkProps {
  /** Phone app bars that also show the page title: the mark alone, no "Ahmedabad University". */
  compact?: boolean;
  /**
   * 'display': on a light bar (student shell): the full-colour logo. Default: on the AU Red bars,
   * the all-white "reverse" logo the brand guide allows on dark grounds.
   */
  look?: 'sans' | 'display';
  className?: string;
}

/**
 * Ahmedabad University's official logo (from ahduni.edu.in): the mark with "Ahmedabad University",
 * or the mark alone in `compact` bars. Never shortened to "AU" in the interface. The image's alt
 * text names the University; the links around it carry their own names.
 */
export function Wordmark({ compact = false, look = 'sans', className }: WordmarkProps) {
  const light = look === 'display';
  const src = compact ? (light ? mark : markReverse) : light ? logo : logoReverse;
  return (
    <img
      src={src}
      alt="Ahmedabad University"
      draggable={false}
      className={cn('block shrink-0 select-none', compact ? 'h-8 w-8' : 'h-10 w-auto', className)}
    />
  );
}
