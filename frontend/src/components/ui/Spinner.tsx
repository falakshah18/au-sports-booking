import { LoaderCircle } from 'lucide-react';
import { cn } from '@/lib/cn';

export interface SpinnerProps {
  /** Icon size in px. */
  size?: number;
  /** Announced to screen readers. Pass `null` when a parent already announces loading. */
  label?: string | null;
  className?: string;
}

export function Spinner({ size = 24, label = 'Loading', className }: SpinnerProps) {
  const icon = (
    <LoaderCircle
      aria-hidden="true"
      size={size}
      strokeWidth={2}
      className={cn('animate-spin motion-reduce:animate-[spin_1.5s_linear_infinite]', className)}
    />
  );
  if (label === null) return icon;
  return (
    <span role="status" className="inline-flex items-center">
      {icon}
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** Centred spinner for whole-page loading states (route guards, lazy routes). */
export function FullPageSpinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex min-h-[60dvh] items-center justify-center text-au-red">
      <Spinner size={32} label={label} />
    </div>
  );
}
