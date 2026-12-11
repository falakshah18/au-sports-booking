import { type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface StatusHeroProps {
  icon: LucideIcon;
  tone: 'gold' | 'amber' | 'neutral';
  /** The page title (Playfair Display). */
  title: ReactNode;
  children?: ReactNode;
}

const tones = {
  gold: 'bg-gold-tint text-gold-dark',
  amber: 'bg-amber-tint text-amber',
  neutral: 'bg-offwhite text-charcoal',
} as const;

/** Big icon in a tinted circle, page title and one explanatory paragraph (S04, S11, S13). */
export function StatusHero({ icon: Icon, tone, title, children }: StatusHeroProps) {
  return (
    <div className="flex flex-col items-center pt-2 text-center">
      <span
        className={cn(
          'flex size-24 items-center justify-center rounded-full md:size-28',
          tones[tone],
        )}
      >
        <Icon aria-hidden="true" size={44} strokeWidth={2} />
      </span>
      <h1 className="mt-6 font-display text-[1.875rem] leading-tight font-bold text-charcoal md:text-[2.25rem]">
        {title}
      </h1>
      {children && <p className="mt-4 text-[1.0625rem] text-slate">{children}</p>}
    </div>
  );
}
