import {
  CircleAlert,
  CircleCheck,
  Info,
  TriangleAlert,
  Eye,
  X,
  type LucideIcon,
} from 'lucide-react';
import { type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { useSurface, type Surface } from './surface';

export type BannerTone = 'info' | 'success' | 'warn' | 'danger' | 'gold';

export interface BannerProps {
  tone?: BannerTone;
  title?: ReactNode;
  /** Body text (or pass children). */
  text?: ReactNode;
  children?: ReactNode;
  /** Usually a small Button or link ("Review IDs"). */
  action?: ReactNode;
  /** Override the tone's default icon. */
  icon?: LucideIcon;
  /** Shows a close button when provided. */
  onDismiss?: () => void;
  /**
   * 'native': the AU Native notice (student pages): a white panel with a 1px hairline, 2px
   * corners and a 3px rule on the left in the tone's colour. Defaults to the nearest
   * SurfaceContext (the student shell provides 'native'; staff pages keep the tinted box).
   */
  variant?: Surface;
  className?: string;
}

const toneStyles: Record<BannerTone, { box: string; icon: string; Icon: LucideIcon }> = {
  info: { box: 'bg-blue-tint border-blue/25', icon: 'text-blue', Icon: Info },
  success: { box: 'bg-green-tint border-green-line', icon: 'text-green', Icon: CircleCheck },
  warn: { box: 'bg-amber-tint border-amber-line', icon: 'text-amber', Icon: TriangleAlert },
  danger: { box: 'bg-danger-tint border-danger/30', icon: 'text-danger', Icon: CircleAlert },
  gold: { box: 'bg-gold-tint border-gold/50', icon: 'text-gold-dark', Icon: Eye },
};

/* AU Native: one colour per state on a white panel. Info is AU Red (the only brand colour). */
const nativeTones: Record<BannerTone, { rule: string; icon: string }> = {
  info: { rule: 'border-l-au-red', icon: 'text-au-red' },
  success: { rule: 'border-l-green', icon: 'text-green' },
  warn: { rule: 'border-l-amber', icon: 'text-amber' },
  danger: { rule: 'border-l-danger', icon: 'text-danger' },
  gold: { rule: 'border-l-gold', icon: 'text-gold-dark' },
};

/** Notification banner (GOV.UK style): icon + title + text + optional action. */
export function Banner({
  tone = 'info',
  title,
  text,
  children,
  action,
  icon,
  onDismiss,
  variant,
  className,
}: BannerProps) {
  const native = useSurface(variant) === 'native';
  const style = toneStyles[tone];
  const Icon = icon ?? style.Icon;
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex text-ink',
        native
          ? cn(
              'gap-2.5 rounded-au border border-l-3 border-line bg-white py-3 pr-3 pl-3.5',
              nativeTones[tone].rule,
            )
          : cn('gap-3 rounded-xl border p-4', style.box),
        className,
      )}
    >
      <Icon
        aria-hidden="true"
        size={native ? 20 : 22}
        strokeWidth={native ? 1.8 : 2}
        className={cn(
          'shrink-0',
          native ? 'mt-0.5' : 'mt-px',
          (native ? nativeTones : toneStyles)[tone].icon,
        )}
      />
      <div className="min-w-0 flex-1">
        {title && (
          <p className={cn('font-semibold', native && 'text-[0.9375rem] leading-snug')}>{title}</p>
        )}
        {(text ?? children) && (
          <div
            className={cn(
              'text-charcoal',
              native ? 'text-[0.875rem] leading-[1.45]' : 'text-[0.9375rem]',
              title && 'mt-0.5',
            )}
          >
            {text ?? children}
          </div>
        )}
        {action && <div className="mt-3 flex flex-wrap gap-2">{action}</div>}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className={cn(
            '-m-2 inline-flex size-11 shrink-0 items-center justify-center text-slate',
            native ? 'rounded-au hover:bg-offwhite hover:text-ink' : 'rounded-lg hover:bg-black/5',
          )}
        >
          <X aria-hidden="true" size={20} strokeWidth={2} />
        </button>
      )}
    </div>
  );
}
