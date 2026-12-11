import { type LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router';
import { cn } from '@/lib/cn';

export interface BottomTab {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  /** Small count badge (e.g. IDs waiting). */
  badge?: number;
}

/** Fixed mobile bottom navigation: icon + visible label, 64px tall, safe-area aware. */
export function BottomTabs({
  tabs,
  label = 'Main',
  className,
}: {
  tabs: BottomTab[];
  label?: string;
  className?: string;
}) {
  return (
    <nav
      aria-label={label}
      className={cn(
        'fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white pb-[env(safe-area-inset-bottom)]',
        className,
      )}
    >
      <ul
        className="mx-auto grid h-tabbar max-w-xl"
        style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
      >
        {tabs.map(({ to, label: tabLabel, icon: Icon, end, badge }) => (
          <li key={to} className="flex">
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) =>
                cn(
                  'group flex flex-1 flex-col items-center justify-center gap-0.5 text-xs transition-colors',
                  isActive ? 'font-bold text-au-red' : 'font-semibold text-slate hover:text-ink',
                )
              }
            >
              <span className="relative flex h-8 w-14 items-center justify-center rounded-full group-aria-[current=page]:bg-au-red-tint">
                <Icon aria-hidden="true" size={24} strokeWidth={2} />
                {badge !== undefined && badge > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-1 right-0 min-w-5 rounded-full bg-au-red px-1 text-center text-[0.6875rem] leading-5 font-bold text-white tabular-nums"
                  >
                    {badge > 99 ? '99+' : badge}
                  </span>
                )}
              </span>
              {tabLabel}
              {badge !== undefined && badge > 0 && (
                <span className="sr-only">, {badge} waiting</span>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
