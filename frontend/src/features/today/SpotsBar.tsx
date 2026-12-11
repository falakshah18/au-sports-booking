import { cn } from '@/lib/cn';

export interface SpotsBarProps {
  capacity: number;
  booked: number;
  tone: 'green' | 'ink' | 'slate';
  size?: 'sm' | 'lg';
  className?: string;
}

const fills = { green: 'bg-green', ink: 'bg-charcoal', slate: 'bg-slate/55' } as const;
const MAX_SEGMENTS = 8;

/**
 * Segmented bar: one segment per spot, filled = booked (AD02 cells, AM02 cards). Decorative —
 * the surrounding text always says the same thing in words ("3 of 4 players").
 */
export function SpotsBar({ capacity, booked, tone, size = 'sm', className }: SpotsBarProps) {
  const height = size === 'lg' ? 'h-2' : 'h-1.5';
  const taken = Math.max(0, Math.min(booked, capacity));
  if (capacity > MAX_SEGMENTS) {
    return (
      <span
        aria-hidden="true"
        className={cn('block w-full overflow-hidden rounded-full bg-line', height, className)}
      >
        <span
          className={cn('block h-full rounded-full', fills[tone])}
          style={{ width: `${(taken / capacity) * 100}%` }}
        />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className={cn('flex w-full gap-1', className)}>
      {Array.from({ length: capacity }, (_, index) => (
        <span
          key={index}
          className={cn('flex-1 rounded-full', height, index < taken ? fills[tone] : 'bg-line')}
        />
      ))}
    </span>
  );
}
