import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { IconButton } from './IconButton';
import { useSurface } from './surface';
import { registerToastHost } from './toast/toastHost';
import { useCloseOnBack } from './useCloseOnBack';
import { useFocusTrap } from './useFocusTrap';

export interface SheetProps {
  open: boolean;
  /** Called on Esc, scrim click and the close button. */
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Action buttons. Stacked full-width on mobile (primary first), right-aligned on desktop. */
  footer?: ReactNode;
  /** Max width of the centred dialog on >=768px. */
  size?: 'sm' | 'md' | 'lg';
  /** Use 'alertdialog' for confirmations of impactful actions. */
  role?: 'dialog' | 'alertdialog';
  initialFocusRef?: RefObject<HTMLElement | null>;
  hideCloseButton?: boolean;
  closeLabel?: string;
  /**
   * 'native' is the AU Native sheet (handoff SPEC §4.6): 3px AU Red top rule, 2px corners, an
   * eyebrow line with a worded "Close" button, a Playfair title in AU Red, footer without a rule.
   */
  variant?: 'default' | 'native';
  /** Native only: the small-caps line above the title ("Check before you book"). */
  eyebrow?: ReactNode;
  /** Native only: a decorative graphic before the title (a SportMark). */
  titleMark?: ReactNode;
  /** Native only: a picture between the eyebrow line and the title (the court's photo). */
  media?: ReactNode;
  /**
   * The Back button (Android, browser, swipe) closes the sheet instead of leaving the page: one
   * history entry is added while it is open (`useCloseOnBack`). Student sheets turn it on.
   */
  closeOnBack?: boolean;
  className?: string;
}

const sizes = { sm: 'md:max-w-sm', md: 'md:max-w-lg', lg: 'md:max-w-2xl' } as const;

/**
 * Bottom sheet on phones (<768px), centred dialog on larger screens.
 * Focus is trapped inside, Esc closes, background is marked aria-modal and covered by a scrim.
 *
 * Never taller than the screen: the eyebrow/Close line stays at the top, the footer actions stay
 * at the bottom, and everything between (media, title, content) scrolls as one area, so the main
 * button is always on screen, even on a phone held sideways or at 200% zoom (raters, 22 Dec 2026).
 * The media is hidden on screens under 500px tall. Toasts shown while the sheet is open appear
 * just above the footer, inside the dialog (`toastHost`).
 */
export function Sheet(props: SheetProps) {
  if (!props.open || typeof document === 'undefined') return null;
  return createPortal(<SheetPanel {...props} />, document.body);
}

function SheetPanel({
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  role = 'dialog',
  initialFocusRef,
  hideCloseButton = false,
  closeLabel = 'Close',
  variant,
  eyebrow,
  titleMark,
  media,
  closeOnBack = false,
  className,
}: SheetProps) {
  // Inside the student and staff panels sheets take the AU Native look unless told otherwise.
  const native = useSurface(variant) === 'native';
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const toastSlotRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, { onEscape: onClose, initialFocusRef });
  useCloseOnBack(closeOnBack, onClose);
  useEffect(() => {
    const slot = toastSlotRef.current;
    return slot ? registerToastHost(slot) : undefined;
  }, []);

  const heading = native ? (
    <div className="flex items-center gap-3.5 px-5 pt-3 pb-2 md:px-6">
      {titleMark}
      <div className="min-w-0 flex-1">
        <h2
          id={titleId}
          className="font-display text-[1.75rem] leading-[1.1] font-normal tracking-[-0.01em] text-ink"
        >
          {title}
        </h2>
        {description && (
          <div id={descriptionId} className="mt-1 text-[0.9375rem] text-charcoal">
            {description}
          </div>
        )}
      </div>
    </div>
  ) : null;

  return (
    <div
      className={cn(
        'fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-6',
        // Clear of the notch and the home indicator when an iPhone is held sideways.
        'pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]',
        'md:pr-[max(1.5rem,env(safe-area-inset-right))] md:pb-[max(1.5rem,env(safe-area-inset-bottom))] md:pl-[max(1.5rem,env(safe-area-inset-left))]',
      )}
    >
      {/* Scrim: pointer-only shortcut; keyboard users close with Esc or the close button. */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        className={cn(
          'absolute inset-0 animate-fade-in',
          native ? 'bg-[rgba(20,22,26,0.48)]' : 'bg-ink/55',
        )}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          'relative flex max-h-[92dvh] w-full animate-sheet-up flex-col overflow-hidden bg-white shadow-xl md:max-h-[calc(100dvh-3rem)]',
          native
            ? 'rounded-t-2xl bg-paper [--radius-au:6px] md:rounded-xl'
            : 'rounded-t-2xl md:rounded-2xl',
          sizes[size],
          className,
        )}
      >
        {native ? (
          <>
            <div
              aria-hidden="true"
              className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full bg-line-strong md:hidden"
            />
            <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-1.5 md:px-6 md:pt-4">
              <span className="text-[0.8125rem] text-slate">{eyebrow}</span>
              {!hideCloseButton && (
                <button
                  type="button"
                  onClick={onClose}
                  className="-mr-2 inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-[0.875rem] font-semibold text-ink hover:bg-white"
                >
                  <X aria-hidden="true" size={17} strokeWidth={2} />
                  {closeLabel}
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <div
              aria-hidden="true"
              className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-line-strong md:hidden"
            />
            <div className="flex shrink-0 items-start gap-3 px-5 pt-3 pb-2 md:px-6 md:pt-5">
              <div className="min-w-0 flex-1 pt-1.5">
                <h2 id={titleId} className="text-xl leading-snug font-bold text-ink">
                  {title}
                </h2>
                {description && (
                  <div id={descriptionId} className="mt-1 text-[0.9375rem] text-slate">
                    {description}
                  </div>
                )}
              </div>
              {!hideCloseButton && (
                <IconButton icon={X} label={closeLabel} onClick={onClose} className="-mr-2" />
              )}
            </div>
          </>
        )}
        {/* One scroll area for everything between the top line and the footer. Focusable and
            named, so keyboard users can scroll it too (WCAG 2.1.1, axe scrollable-region). */}
        {(heading || children) && (
          <div
            data-sheet-body=""
            role="region"
            aria-labelledby={titleId}
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain focus-visible:outline-offset-[-3px]"
          >
            {native && media && (
              <div className="px-5 pb-1 md:px-6 [@media(max-height:500px)]:hidden">{media}</div>
            )}
            {heading}
            {children && <div className="px-5 pb-4 md:px-6">{children}</div>}
          </div>
        )}
        <div
          ref={toastSlotRef}
          data-toast-slot=""
          className={cn('shrink-0 empty:hidden', !footer && 'pb-2')}
        />
        {/* With no footer, the body's last line and a toast both stay above the home indicator
            (review of #354, round 4: a toast in the Today roster sat under it). */}
        {!footer && (
          <div data-sheet-bottom-inset="" className="shrink-0 pb-[env(safe-area-inset-bottom)]" />
        )}
        {footer && (
          <div
            data-sheet-footer=""
            className={cn(
              'flex shrink-0 flex-col gap-2 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-6',
              native
                ? 'gap-1 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))]'
                : 'border-t border-line pt-4 md:flex-row-reverse md:justify-start',
            )}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
