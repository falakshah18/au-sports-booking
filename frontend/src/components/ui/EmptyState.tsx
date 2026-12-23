import { Inbox, type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { useSurface, type Surface } from './surface';

export interface EmptyStateProps {
  icon?: LucideIcon;
  /** Say what's happening ("No IDs waiting — you're all caught up"). */
  title: ReactNode;
  /** Say what to do next. */
  text?: ReactNode;
  action?: ReactNode;
  /** Make the title a heading when the empty state is the whole page (not-found, no access). */
  headingLevel?: 1 | 2;
  /**
   * 'native': AU Native (student pages): words under an ink rule, left-aligned, a small line
   * icon beside the title, no grey disc. Defaults to the nearest SurfaceContext.
   */
  variant?: Surface;
  /**
   * Native only: the empty state sits inside a bordered box (the ID checks review panel), so it
   * gets side padding and no ink rule of its own, which would double the box's top border.
   */
  framed?: boolean;
  className?: string;
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  text,
  action,
  headingLevel,
  variant,
  framed = false,
  className,
}: EmptyStateProps) {
  const native = useSurface(variant) === 'native';
  const Title = headingLevel ? (`h${headingLevel}` as const) : 'p';
  if (native) {
    return (
      <div className={cn(framed ? 'px-5 pt-5 pb-8' : 'border-t border-ink pt-5 pb-8', className)}>
        <div className="flex min-w-0 items-center gap-2.5">
          <Icon aria-hidden="true" size={22} strokeWidth={1.6} className="shrink-0 text-slate" />
          {/* Playfair 400, like the page titles (bold read as a different style; raters 22 Dec). */}
          <Title className="min-w-0 font-display text-[1.375rem] leading-[1.15] font-normal wrap-anywhere text-ink">
            {title}
          </Title>
        </div>
        {text && (
          <p className="mt-1.5 max-w-md text-[0.9375rem] leading-[1.45] wrap-anywhere text-charcoal">
            {text}
          </p>
        )}
        {action && <div className="mt-5 flex flex-wrap gap-2">{action}</div>}
      </div>
    );
  }
  return (
    <div className={cn('flex flex-col items-center px-6 py-10 text-center', className)}>
      <span className="mb-3 flex size-14 items-center justify-center rounded-full bg-offwhite text-slate">
        <Icon aria-hidden="true" size={28} strokeWidth={2} />
      </span>
      <Title className="text-lg font-semibold text-ink">{title}</Title>
      {text && <p className="mt-1 max-w-sm text-[0.9375rem] text-slate">{text}</p>}
      {action && <div className="mt-4 flex flex-wrap justify-center gap-2">{action}</div>}
    </div>
  );
}
