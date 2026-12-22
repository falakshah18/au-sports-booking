import logo from '@/assets/brand/au-logo.webp';
import logoReverse from '@/assets/brand/au-logo-reverse.webp';
import mark from '@/assets/brand/au-mark.webp';
import markReverse from '@/assets/brand/au-mark-reverse.webp';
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
      // The files' own size (450 × 162 logo, 161 × 162 mark): the bar keeps its width while the
      // logo loads. CSS sets the drawn size.
      width={compact ? 161 : 450}
      height={162}
      draggable={false}
      className={cn('block shrink-0 select-none', compact ? 'h-8 w-8' : 'h-10 w-auto', className)}
    />
  );
}
