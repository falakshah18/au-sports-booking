import { cn } from '@/lib/cn';

export interface ProgressBarProps {
  value: number;
  max?: number;
  /** Accessible name ("Step 1 of 2", "Spots booked today"). */
  label: string;
  /** Show the label above the bar. */
  showLabel?: boolean;
  tone?: 'gold' | 'red' | 'green' | 'white';
  size?: 'sm' | 'md';
  /** Translucent white track for use on the AU-red header. */
  onDark?: boolean;
  className?: string;
}

const tones = { gold: 'bg-gold', red: 'bg-au-red', green: 'bg-green', white: 'bg-white' } as const;

export function ProgressBar({
  value,
  max = 100,
  label,
  showLabel = false,
  tone = 'gold',
  size = 'md',
  onDark = false,
  className,
}: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(value, max));
  const percent = max > 0 ? (clamped / max) * 100 : 0;
  return (
    <div className={className}>
      {showLabel && <p className="mb-1 text-sm font-semibold text-slate">{label}</p>}
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={clamped}
        className={cn(
          'w-full overflow-hidden rounded-full',
          tone === 'white' ? 'bg-white/25' : onDark ? 'bg-white/75' : 'bg-line',
          size === 'md' ? 'h-2' : 'h-1.5',
        )}
      >
        <div
          className={cn('h-full rounded-full transition-[width]', tones[tone])}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
}
