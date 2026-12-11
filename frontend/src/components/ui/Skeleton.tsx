import { cn } from '@/lib/cn';

export interface SkeletonProps {
  className?: string;
  /** Render N stacked text lines instead of one block. */
  lines?: number;
}

/** Loading placeholder. Hidden from screen readers — pair with a Spinner/label for announcements. */
export function Skeleton({ className, lines }: SkeletonProps) {
  if (lines && lines > 1) {
    return (
      <div aria-hidden="true" className={cn('flex flex-col gap-2', className)}>
        {Array.from({ length: lines }, (_, index) => (
          <div
            key={index}
            className={cn('h-4 animate-pulse rounded bg-line', index === lines - 1 && 'w-2/3')}
          />
        ))}
      </div>
    );
  }
  return <div aria-hidden="true" className={cn('h-4 animate-pulse rounded bg-line', className)} />;
}
