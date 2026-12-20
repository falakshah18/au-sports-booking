/**
 * AU Native sport mark: a plaque with chamfered corners, a double rule, and the sport's
 * initials in Playfair Display. Drop into frontend/src/components/brand/SportMark.tsx.
 *
 * Modes:
 *  - line: AU Red outline on white (default; chips, booking rows)
 *  - on:   AU Red fill, white initials, gold inner hairline (selected chip, confirm sheet, share card)
 *  - off:  grey outline (cancelled or past bookings)
 * Below 36px the inner rule is dropped and the stroke thickens, so it stays crisp at chip size.
 * Decorative: always aria-hidden. The sport name is always written next to it.
 */
import { sportMeta } from './sportMeta';

export type SportMarkMode = 'line' | 'on' | 'off';

export interface SportMarkProps {
  sportName: string;
  size?: number;
  mode?: SportMarkMode;
  className?: string;
}

const AU_RED = '#801214';
const GOLD = '#AE9562';
const OFF = '#9A9590';

export function SportMark({ sportName, size = 40, mode = 'line', className }: SportMarkProps) {
  const on = mode === 'on';
  const fg = on ? '#FFFFFF' : mode === 'off' ? OFF : AU_RED;
  const small = size < 36;
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
      focusable="false"
      style={{ flex: 'none', display: 'block' }}
    >
      <path
        d="M17 1.5H83L98.5 17V83L83 98.5H17L1.5 83V17Z"
        fill={on ? AU_RED : '#FFFFFF'}
        stroke={on ? AU_RED : fg}
        strokeWidth={small ? 4 : 2.6}
      />
      {!small && (
        <path
          d="M19.5 8H80.5L92 19.5V80.5L80.5 92H19.5L8 80.5V19.5Z"
          fill="none"
          stroke={on ? GOLD : fg}
          strokeWidth={1.2}
          opacity={on ? 1 : 0.55}
        />
      )}
      <text
        x="50"
        y="53"
        textAnchor="middle"
        dominantBaseline="middle"
        fontFamily="'Playfair Display', Georgia, serif"
        fontWeight={700}
        fontSize={small ? 46 : 42}
        letterSpacing={-1}
        fill={fg}
      >
        {sportMeta(sportName).initials}
      </text>
    </svg>
  );
}
