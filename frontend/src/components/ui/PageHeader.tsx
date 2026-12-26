import { ChevronLeft } from 'lucide-react';
import { type ReactNode, type Ref } from 'react';
import { Link } from 'react-router';
import { cn } from '@/lib/cn';

export interface PageHeaderProps {
  /** Page title in Playfair Display (the only place the display font is used, with greetings). */
  title: ReactNode;
  subtitle?: ReactNode;
  /** Small line above the title, e.g. `<><CalendarDays size={18} aria-hidden /> Today · Thursday 11 December</>`. */
  eyebrow?: ReactNode;
  /** Right-aligned actions on desktop; wraps below on phones. */
  actions?: ReactNode;
  back?: { to: string; label: string };
  className?: string;
  /** Focus target after an action (e.g. Discard) that unmounts the focused control. */
  titleRef?: Ref<HTMLHeadingElement>;
}

export function PageHeader({
  title,
  subtitle,
  eyebrow,
  actions,
  back,
  className,
  titleRef,
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        'mb-6 flex flex-col gap-3 md:mb-8 md:flex-row md:items-end md:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        {back && (
          <Link
            to={back.to}
            className="-ml-1 mb-1 inline-flex min-h-11 items-center gap-1 rounded-au pr-2 text-[0.9375rem] font-semibold text-au-red hover:underline"
          >
            <ChevronLeft aria-hidden="true" size={18} strokeWidth={2} />
            {back.label}
          </Link>
        )}
        {eyebrow && (
          <div className="mb-1.5 flex items-center gap-1.5 text-[0.875rem] text-slate">
            {eyebrow}
          </div>
        )}
        <h1
          ref={titleRef}
          tabIndex={titleRef ? -1 : undefined}
          className="font-display text-[2rem] leading-[1.1] font-normal tracking-[-0.01em] wrap-anywhere text-ink outline-none md:text-[2.5rem]"
        >
          {title}
        </h1>
        {subtitle && <p className="mt-1.5 text-[0.9375rem] leading-[1.5] text-slate">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 md:shrink-0">{actions}</div>}
    </header>
  );
}
