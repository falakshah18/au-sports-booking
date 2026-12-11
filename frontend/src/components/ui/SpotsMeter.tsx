import { cn } from '@/lib/cn';

export interface SpotsMeterProps {
  capacity: number;
  /** Spots booked. Filled dots = taken. */
  taken: number;
  size?: 'sm' | 'md';
  /** Hide from screen readers when the surrounding text already says the count. */
  decorative?: boolean;
  className?: string;
}

const MAX_DOTS = 8;

/** Dot meter for shared courts: ●●○○ = 2 of 4 taken. Falls back to a bar above 8 spots. */
export function SpotsMeter({
  capacity,
  taken,
  size = 'md',
  decorative = false,
  className,
}: SpotsMeterProps) {
  const safeTaken = Math.max(0, Math.min(taken, capacity));
  const label = `${safeTaken} of ${capacity} spots taken`;
  const a11y = decorative
    ? ({ 'aria-hidden': true } as const)
    : ({ role: 'img', 'aria-label': label } as const);

  if (capacity > MAX_DOTS) {
    return (
      <span
        {...a11y}
        className={cn(
          'inline-block h-1.5 w-12 overflow-hidden rounded-full bg-current/20',
          className,
        )}
      >
        <span
          className="block h-full rounded-full bg-current"
          style={{ width: `${(safeTaken / capacity) * 100}%` }}
        />
      </span>
    );
  }

  const dot = size === 'md' ? 'size-2' : 'size-1.5';
  return (
    <span {...a11y} className={cn('inline-flex items-center gap-1', className)}>
      {Array.from({ length: capacity }, (_, index) => (
        <span
          key={index}
          className={cn(
            dot,
            'rounded-full border border-current',
            index < safeTaken ? 'bg-current' : 'bg-transparent',
          )}
        />
      ))}
    </span>
  );
}
