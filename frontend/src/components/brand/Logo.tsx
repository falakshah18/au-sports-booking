import horizontalColour from '@/assets/brand/au-logo-horizontal.svg';
import horizontalWhite from '@/assets/brand/au-logo-horizontal-white.svg';
import markColour from '@/assets/brand/au-mark.svg';
import markWhite from '@/assets/brand/au-mark-white.svg';
import verticalColour from '@/assets/brand/au-logo-vertical.svg';
import verticalWhite from '@/assets/brand/au-logo-vertical-white.svg';
import { cn } from '@/lib/cn';

export type LogoVariant = 'horizontal' | 'vertical' | 'mark';
export type LogoTone = 'colour' | 'white';

export interface LogoProps {
  variant?: LogoVariant;
  /** 'white' is the official reversal for the AU-red header. Never recolour otherwise. */
  tone?: LogoTone;
  /** Rendered height in px. Raised automatically if it would break the minimum width. */
  height?: number;
  className?: string;
}

/** viewBox width / height of each SVG, and the brand-guideline minimum web width. */
const SPECS: Record<
  LogoVariant,
  { ratio: number; minWidth: number; src: Record<LogoTone, string> }
> = {
  horizontal: {
    ratio: 382.92 / 125.32,
    minWidth: 125,
    src: { colour: horizontalColour, white: horizontalWhite },
  },
  vertical: {
    ratio: 208 / 206.94,
    minWidth: 75,
    src: { colour: verticalColour, white: verticalWhite },
  },
  mark: { ratio: 1, minWidth: 0, src: { colour: markColour, white: markWhite } },
};

/** Size that respects the brand minimum width (horizontal >= 125px, vertical >= 75px). */
function logoSize(variant: LogoVariant, height: number): { width: number; height: number } {
  const { ratio, minWidth } = SPECS[variant];
  const width = Math.max(height * ratio, minWidth);
  return { width: Math.round(width), height: Math.round(width / ratio) };
}

/**
 * Official Ahmedabad University logo (vectors from the brand guidelines). No shadows, patterns
 * behind it, stretching or rotating; keep clear space around it.
 */
export function Logo({
  variant = 'horizontal',
  tone = 'colour',
  height = 40,
  className,
}: LogoProps) {
  const size = logoSize(variant, height);
  return (
    <img
      src={SPECS[variant].src[tone]}
      alt="Ahmedabad University"
      width={size.width}
      height={size.height}
      draggable={false}
      className={cn('block shrink-0 select-none', className)}
      style={{ width: size.width, height: size.height }}
    />
  );
}
