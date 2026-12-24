import { type LucideIcon } from 'lucide-react';
import { Link, NavLink, useLocation } from 'react-router';
import { cn } from '@/lib/cn';

export interface BottomTab {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  /** Small count badge (e.g. IDs waiting). */
  badge?: number;
  /**
   * Other paths that belong to this tab: the tab shows as the current section there (staff "More"
   * on History or the Activity log, which have no tab of their own; raters, 22 Dec 2026).
   */
  match?: readonly string[];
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
  const { pathname } = useLocation();
  const inSection = (match: readonly string[] | undefined) =>
    match?.some((path) => pathname === path || pathname.startsWith(`${path}/`)) ?? false;
  return (
    <nav
      aria-label={label}
      // index.css lifts toasts above the tabs while this is on the page.
      data-bottom-tabs=""
      className={cn(
        'fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white pb-[env(safe-area-inset-bottom)]',
        className,
      )}
    >
      <ul
        className="mx-auto grid h-tabbar max-w-xl"
        style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
      >
        {tabs.map(({ to, label: tabLabel, icon: Icon, end, badge, match }) => {
          const section = inSection(match);
          const tabClass = (current: boolean) =>
            cn(
              'group relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[0.78125rem] transition-colors',
              current
                ? // forced-colors: the red bar is a fill, which high contrast drops.
                  'font-semibold text-au-red before:absolute before:inset-x-[30%] before:-top-px before:h-0.5 before:bg-au-red forced-colors:outline-2 forced-colors:-outline-offset-4 forced-colors:outline-[Highlight]'
                : 'font-normal text-slate hover:text-ink',
            );
          const content = (
            <>
              <span className="relative flex h-6 w-14 max-w-full items-center justify-center">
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
              {/* Truncates instead of spilling past a 320 px screen at 130% text. */}
              <span className="max-w-full truncate px-0.5">{tabLabel}</span>
              {badge !== undefined && badge > 0 && (
                <span className="sr-only">, {badge} waiting</span>
              )}
            </>
          );
          return (
            <li key={to} className="flex min-w-0">
              {section ? (
                // The section's tab on one of its pages: aria-current "true", as it is not this
                // exact page (NavLink only marks its own path).
                <Link to={to} aria-current="true" className={tabClass(true)}>
                  {content}
                </Link>
              ) : (
                <NavLink to={to} end={end} className={({ isActive }) => tabClass(isActive)}>
                  {content}
                </NavLink>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
