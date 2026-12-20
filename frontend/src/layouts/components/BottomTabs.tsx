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

/**
 * Fixed mobile bottom navigation in AU Native (handoff SPEC §4.11): white, a 1px top rule, icon +
 * visible label; the active tab is AU Red 600 with a 2px bar on top. 64px tall, safe-area aware.
 */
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
                  'group relative flex flex-1 flex-col items-center justify-center gap-1 text-[0.78125rem] transition-colors',
                  isActive
                    ? 'font-semibold text-au-red before:absolute before:inset-x-[30%] before:-top-px before:h-0.5 before:bg-au-red'
                    : 'font-normal text-slate hover:text-ink',
                )
              }
            >
              <span className="relative flex h-6 w-14 items-center justify-center">
                <Icon aria-hidden="true" size={22} strokeWidth={1.6} />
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
