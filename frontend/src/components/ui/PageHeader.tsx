import { ChevronLeft } from 'lucide-react';
import { type ReactNode } from 'react';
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
}

export function PageHeader({
  title,
  subtitle,
  eyebrow,
  actions,
  back,
  className,
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        'mb-5 flex flex-col gap-3 md:mb-6 md:flex-row md:items-end md:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        {back && (
          <Link
            to={back.to}
            className="-ml-1 mb-2 inline-flex min-h-11 items-center gap-1 rounded-lg pr-2 font-semibold text-au-red hover:underline"
          >
            <ChevronLeft aria-hidden="true" size={20} strokeWidth={2} />
            {back.label}
          </Link>
        )}
        {eyebrow && (
          <div className="mb-1 flex items-center gap-1.5 text-[0.9375rem] text-slate">
            {eyebrow}
          </div>
        )}
        <h1 className="font-display text-[1.75rem] leading-tight font-bold text-charcoal md:text-[2.25rem]">
          {title}
        </h1>
        {subtitle && <p className="mt-1 text-base text-slate">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
