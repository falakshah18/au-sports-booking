import { cn } from '@/lib/cn';
import { useSurface, type Surface } from './surface';

export interface SkeletonProps {
  className?: string;
  /** Render N stacked text lines instead of one block. */
  lines?: number;
  /** 'native' (student pages): 2px corners and a stone fill. Defaults to the SurfaceContext. */
  variant?: Surface;
}

/** Loading placeholder. Hidden from screen readers — pair with a Spinner/label for announcements. */
export function Skeleton({ className, lines, variant }: SkeletonProps) {
  const native = useSurface(variant) === 'native';
  // max-w-full: a fixed width (w-40) grows with 200% text and must not widen the page.
  const block = cn(
    'h-4 max-w-full animate-pulse',
    native ? 'rounded-au bg-offwhite' : 'rounded bg-line',
  );
  if (lines && lines > 1) {
    return (
      <div aria-hidden="true" className={cn('flex flex-col gap-2', className)}>
        {Array.from({ length: lines }, (_, index) => (
          <div key={index} className={cn(block, index === lines - 1 && 'w-2/3')} />
        ))}
      </div>
    );
  }
  return <div aria-hidden="true" className={cn(block, className)} />;
}
