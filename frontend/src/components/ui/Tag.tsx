import { type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type TagTone =
  'neutral' | 'red' | 'green' | 'amber' | 'blue' | 'gold' | 'danger' | 'solidRed';

export interface TagProps {
  tone?: TagTone;
  icon?: LucideIcon;
  size?: 'sm' | 'md';
  /** Let a long label wrap (tables and cards); labels stay on one line by default. */
  wrap?: boolean;
  className?: string;
  children: ReactNode;
}

const tones: Record<TagTone, string> = {
  neutral: 'bg-offwhite text-charcoal border-line',
  red: 'bg-au-red-tint text-au-red border-au-red/20',
  green: 'bg-green-tint text-green border-green-line',
  amber: 'bg-amber-tint text-amber border-amber-line',
  blue: 'bg-blue-tint text-blue border-blue/25',
  gold: 'bg-gold-tint text-gold-dark border-gold/50',
  danger: 'bg-danger-tint text-danger border-danger/25',
  solidRed: 'bg-au-red text-white border-au-red',
};

/** Small status label. Always words (+ optional icon); colour is never the only cue. */
export function Tag({
  tone = 'neutral',
  icon: Icon,
  size = 'md',
  wrap,
  className,
  children,
}: TagProps) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 rounded-au border font-semibold',
        wrap ? 'wrap-anywhere text-left whitespace-normal' : 'whitespace-nowrap',
        size === 'md' ? 'px-2.5 py-0.5 text-sm' : 'px-2 py-px text-xs',
        tones[tone],
        className,
      )}
    >
      {Icon && (
        <Icon
          aria-hidden="true"
          size={size === 'md' ? 15 : 13}
          strokeWidth={2}
          className="shrink-0"
        />
      )}
      {children}
    </span>
  );
}
