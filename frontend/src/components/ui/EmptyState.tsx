import { Inbox, type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface EmptyStateProps {
  icon?: LucideIcon;
  /** Say what's happening ("No IDs waiting — you're all caught up"). */
  title: ReactNode;
  /** Say what to do next. */
  text?: ReactNode;
  action?: ReactNode;
  /** Make the title a heading when the empty state is the whole page (not-found, no access). */
  headingLevel?: 1 | 2;
  className?: string;
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  text,
  action,
  headingLevel,
  className,
}: EmptyStateProps) {
  const Title = headingLevel ? (`h${headingLevel}` as const) : 'p';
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
