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
  className?: string;
}

const toneStyles: Record<BannerTone, { box: string; icon: string; Icon: LucideIcon }> = {
  info: { box: 'bg-blue-tint border-blue/25', icon: 'text-blue', Icon: Info },
  success: { box: 'bg-green-tint border-green-line', icon: 'text-green', Icon: CircleCheck },
  warn: { box: 'bg-amber-tint border-amber-line', icon: 'text-amber', Icon: TriangleAlert },
  danger: { box: 'bg-danger-tint border-danger/30', icon: 'text-danger', Icon: CircleAlert },
  gold: { box: 'bg-gold-tint border-gold/50', icon: 'text-gold-dark', Icon: Eye },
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
  className,
}: BannerProps) {
  const style = toneStyles[tone];
  const Icon = icon ?? style.Icon;
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn('flex gap-3 rounded-xl border p-4 text-ink', style.box, className)}
    >
      <Icon
        aria-hidden="true"
        size={22}
        strokeWidth={2}
        className={cn('mt-px shrink-0', style.icon)}
      />
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        {(text ?? children) && (
          <div className={cn('text-[0.9375rem] text-charcoal', title && 'mt-0.5')}>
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
          className="-m-2 inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-slate hover:bg-black/5"
        >
          <X aria-hidden="true" size={20} strokeWidth={2} />
        </button>
      )}
    </div>
  );
}
