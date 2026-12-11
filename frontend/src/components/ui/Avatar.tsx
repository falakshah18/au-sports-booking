import { cn } from '@/lib/cn';
import { initialsOf } from '@/lib/initials';

export interface AvatarProps {
  name: string;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'red' | 'gold' | 'neutral' | 'onDark';
  /** Decorative by default (the name is usually written next to it). */
  decorative?: boolean;
  className?: string;
}

const sizes = { sm: 'size-8 text-xs', md: 'size-10 text-sm', lg: 'size-14 text-lg' } as const;
const tones = {
  red: 'bg-au-red-tint text-au-red',
  gold: 'bg-gold-tint text-gold-dark',
  neutral: 'bg-offwhite text-charcoal',
  onDark: 'bg-white/15 text-white',
} as const;

/** Initials avatar (no photos of students are ever shown in lists). */
export function Avatar({
  name,
  size = 'md',
  tone = 'red',
  decorative = true,
  className,
}: AvatarProps) {
  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : name}
      aria-hidden={decorative || undefined}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-bold select-none',
        sizes[size],
        tones[tone],
        className,
      )}
    >
      {initialsOf(name)}
    </span>
  );
}
