import { ChevronDown, CircleUser, LogOut } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { Link } from 'react-router';
import { useSession } from '@/auth/useSession';
import { Avatar } from '@/components/ui';
import { cn } from '@/lib/cn';
import { initialsOf } from '@/lib/initials';

/** Desktop avatar button with a small popover: name, email, optional Profile link, Sign out. */
export function UserMenu({
  profileTo,
  showName = true,
  tone = 'onDark',
}: {
  profileTo?: string;
  showName?: boolean;
  /** 'onDark' on the AU-red staff bars; 'light' on the AU Native white bar (student shell). */
  tone?: 'onDark' | 'light';
}) {
  const light = tone === 'light';
  const { me, signOut } = useSession();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const buttonId = useId();
  const pendingFocus = useRef<'first' | 'last' | null>(null);

  function menuItems(): HTMLElement[] {
    return Array.from(
      containerRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
  }

  useEffect(() => {
    if (!open || !pendingFocus.current) return;
    const items = Array.from(
      containerRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    const target = pendingFocus.current === 'first' ? items[0] : items.at(-1);
    pendingFocus.current = null;
    target?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // This Escape is the menu's: other listeners leave a used Escape alone (the Block courts
      // panel, the install card), so closing the menu closes nothing else (round 5, staff-r4-6).
      // Listened for first (capture), so it is marked used before they see it.
      event.preventDefault();
      // Focus inside the menu would be lost with it: put it back on the button (WCAG 2.4.3).
      if (containerRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
      setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  if (!me) return null;

  function onButtonKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (open) {
      const items = menuItems();
      const target = event.key === 'ArrowDown' ? items[0] : items.at(-1);
      target?.focus();
      return;
    }
    pendingFocus.current = event.key === 'ArrowDown' ? 'first' : 'last';
    setOpen(true);
  }

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLUListElement>) {
    const items = menuItems();
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(index + 1) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items.at(-1)?.focus();
    }
  }

  return (
    <div ref={containerRef} className="relative min-w-0">
      <button
        ref={buttonRef}
        id={buttonId}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={onButtonKeyDown}
        className={cn(
          'flex min-h-11 min-w-0 items-center gap-2 px-2',
          light
            ? 'rounded-au text-ink hover:bg-offwhite'
            : 'rounded-lg text-white hover:bg-white/10',
        )}
      >
        {light ? (
          // AU Native: the Profile page's square AU Red avatar, small.
          <span
            aria-hidden="true"
            className="grid size-8 shrink-0 place-items-center rounded-au bg-au-red font-display text-[0.8125rem] font-bold text-white select-none"
          >
            {initialsOf(me.full_name)}
          </span>
        ) : (
          <Avatar name={me.full_name} tone="onDark" size="sm" />
        )}
        {showName && (
          <span className="min-w-0 max-w-40 shrink truncate font-semibold">{me.full_name}</span>
        )}
        <ChevronDown
          aria-hidden="true"
          size={18}
          strokeWidth={2}
          className={cn('shrink-0 transition-transform', open && 'rotate-180')}
        />
        <span className="sr-only">Account menu</span>
      </button>
      {open && (
        <div
          id={menuId}
          className={cn(
            'absolute top-full right-0 z-40 mt-2 w-64 max-w-[calc(100vw-1rem)] border border-line bg-white p-2 text-ink shadow-lg',
            light ? 'rounded-au' : 'rounded-xl',
          )}
        >
          <div className="px-3 py-2">
            <p className="font-semibold wrap-anywhere">{me.full_name}</p>
            <p className="text-sm wrap-anywhere text-slate">{me.email}</p>
          </div>
          <ul
            role="menu"
            aria-labelledby={buttonId}
            onKeyDown={onMenuKeyDown}
            className="mt-1 border-t border-line pt-1"
          >
            {profileTo && (
              <li role="none">
                <Link
                  role="menuitem"
                  to={profileTo}
                  onClick={() => setOpen(false)}
                  className={cn(
                    'flex min-h-11 items-center gap-2 px-3 font-semibold hover:bg-offwhite',
                    light ? 'rounded-au' : 'rounded-lg',
                  )}
                >
                  <CircleUser aria-hidden="true" size={20} strokeWidth={2} className="shrink-0" />
                  Profile
                </Link>
              </li>
            )}
            <li role="none">
              <button
                type="button"
                role="menuitem"
                onClick={() => void signOut()}
                className={cn(
                  'flex min-h-11 w-full items-center gap-2 px-3 font-semibold text-au-red hover:bg-au-red-tint',
                  light ? 'rounded-au' : 'rounded-lg',
                )}
              >
                <LogOut aria-hidden="true" size={20} strokeWidth={2} className="shrink-0" />
                Sign out
              </button>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
