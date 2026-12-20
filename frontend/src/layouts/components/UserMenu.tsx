import { ChevronDown, CircleUser, LogOut } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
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

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      // Focus inside the menu would be lost with it: put it back on the button (WCAG 2.4.3).
      if (containerRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
      setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!me) return null;

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          'flex min-h-11 items-center gap-2 px-2',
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
        {showName && <span className="max-w-40 truncate font-semibold">{me.full_name}</span>}
        <ChevronDown
          aria-hidden="true"
          size={18}
          strokeWidth={2}
          className={cn('transition-transform', open && 'rotate-180')}
        />
        <span className="sr-only">Account menu</span>
      </button>
      {open && (
        <div
          id={menuId}
          className={cn(
            'absolute top-full right-0 z-40 mt-2 w-64 border border-line bg-white p-2 text-ink shadow-lg',
            light ? 'rounded-au' : 'rounded-xl',
          )}
        >
          <div className="px-3 py-2">
            <p className="font-semibold wrap-anywhere">{me.full_name}</p>
            <p className="text-sm wrap-anywhere text-slate">{me.email}</p>
          </div>
          <ul className="mt-1 border-t border-line pt-1">
            {profileTo && (
              <li>
                <Link
                  to={profileTo}
                  onClick={() => setOpen(false)}
                  className={cn(
                    'flex min-h-11 items-center gap-2 px-3 font-semibold hover:bg-offwhite',
                    light ? 'rounded-au' : 'rounded-lg',
                  )}
                >
                  <CircleUser aria-hidden="true" size={20} strokeWidth={2} />
                  Profile
                </Link>
              </li>
            )}
            <li>
              <button
                type="button"
                onClick={() => void signOut()}
                className={cn(
                  'flex min-h-11 w-full items-center gap-2 px-3 font-semibold text-au-red hover:bg-au-red-tint',
                  light ? 'rounded-au' : 'rounded-lg',
                )}
              >
                <LogOut aria-hidden="true" size={20} strokeWidth={2} />
                Sign out
              </button>
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
