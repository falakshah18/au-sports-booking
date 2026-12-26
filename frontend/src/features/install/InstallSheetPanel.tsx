import {
  Download,
  Ellipsis,
  EllipsisVertical,
  Share,
  SquarePlus,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { Button, VisuallyHidden } from '@/components/ui';
import { focusMainContent } from '@/components/ui/useFocusTrap';
import { cn } from '@/lib/cn';
import { coversKeepClear, KEEP_CLEAR_ATTRIBUTE } from './keepClear';
import type { InstallGuide } from './platform';

export interface InstallSheetPanelProps {
  /** 'prompt': the browser can install it (one Install button); otherwise one line of steps. */
  variant: 'prompt' | InstallGuide;
  onInstall: () => void;
  /** The close X and Escape: hides it for this visit to the page. */
  onClose: () => void;
  /**
   * Asked for ("Install the app" in the sign-in footer): focus moves into the card, so it is read
   * out. Shown by itself it takes no focus.
   */
  takeFocus?: boolean;
  /**
   * Shown by itself: called when the card, where it sits, would cover the page's primary action
   * (keepClear.ts: the sign-in button), so the popup steps aside. Checked as the card appears and
   * whenever the card, that action or the window changes size (turning the phone, larger text),
   * before anything is painted. Left out when the card was asked for: then it stays.
   */
  onCovers?: () => void;
  /** Called once the card has really appeared (it did not step aside as it came up). */
  onShown?: () => void;
}

/**
 * The space the card asks the page to keep free at the bottom while it shows, on <html>: the
 * sign-in page (a spacer, LoginPage) and the student and staff layouts pad by it.
 */
const INSTALL_CARD_SPACE = '--install-card-space';
/** The gap kept between the page's last line and the top of the card. */
const GAP_ABOVE_PX = 12;

/** A control's name as the browser shows it, with its icon ("Share" with the share icon). */
function Control({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <strong className="inline-flex items-baseline gap-[3px] font-semibold whitespace-nowrap text-ink">
      {Icon && (
        <Icon aria-hidden="true" size={15} strokeWidth={2} className="shrink-0 self-center" />
      )}
      {children}
    </strong>
  );
}

/** "···" (Safari's and Edge's menu button on iOS), read out as "More". */
const more = (
  <>
    <Ellipsis aria-hidden="true" size={15} strokeWidth={2.25} className="inline align-[-3px]" />
    <VisuallyHidden>More</VisuallyHidden>
  </>
);
/** "⋮" (Chrome's, Firefox's and in-app browsers' menu on Android), read out as "the menu". */
const menu = (
  <>
    <EllipsisVertical aria-hidden="true" size={15} className="inline align-[-3px]" />
    <VisuallyHidden>the menu</VisuallyHidden>
  </>
);
const share = <Control icon={Share}>Share</Control>;
const addToHome = <Control icon={SquarePlus}>Add to Home Screen</Control>;
const noShare = <>No Share button? Tap {more} first.</>;

/**
 * Each browser without an install API: one line that says what to tap, with the browser's own
 * icons inline, and at most one short hint (owner, 23 Dec 2026: three numbered steps were too big).
 */
const INSTRUCTIONS: Record<InstallGuide, { line: ReactNode; hint?: ReactNode }> = {
  'ios-safari': {
    line: (
      <>
        Tap {share}, then {addToHome}.
      </>
    ),
    // Safari on iOS 26 tucks Share under "···" in the compact tab bar.
    hint: noShare,
  },
  'ios-chrome': {
    line: (
      <>
        Tap {share} in the address bar, then {addToHome}.
      </>
    ),
  },
  'ios-edge': {
    line: (
      <>
        Tap {share} in the address bar, then {addToHome}.
      </>
    ),
    hint: noShare,
  },
  // Firefox, Opera and in-app browsers (Instagram, Facebook…) on iOS cannot add to the home screen.
  'ios-open-in-safari': {
    line: (
      <>
        Open this page in <Control>Safari</Control>, then tap {share} and {addToHome}.
      </>
    ),
    hint: (
      <>
        In an app like Instagram, tap {more} and choose <Control>Open in browser</Control>.
      </>
    ),
  },
  'android-open-in-browser': {
    line: (
      <>
        Open this page in <Control>Chrome</Control>: tap {menu} and choose{' '}
        <Control>Open in Chrome</Control>.
      </>
    ),
    hint: (
      <>
        Chrome then offers <Control>Install</Control>.
      </>
    ),
  },
  'android-firefox': {
    line: (
      <>
        Tap {menu}, then <Control>Install</Control> or <Control>Add to Home screen</Control>.
      </>
    ),
    hint: (
      <>
        Then tap <Control>Add automatically</Control>.
      </>
    ),
  },
};

/**
 * Tells the page how much room to keep free at its bottom while the card shows: the card's
 * height, its gap to the bottom edge and a 12px gap above it, as `--install-card-space` on <html>
 * (the sign-in page and the student and staff layouts pad by it). Layout sizes only, so the
 * slide-in does not change it; measured again when the card, the page's primary action (or the
 * boxes around it) or the window changes size, and when a primary action turns up after the card
 * (the sign-in page can render after the card, behind a slow sign-in check: FRONTEND-0).
 * `onMeasured` gets where that room starts, from the top of the screen, each time, and whether
 * the check came from the browser (an observer or `resize`) rather than from React's commit.
 */
function useReservedSpace(
  card: RefObject<HTMLElement | null>,
  onMeasured: (clearAbove: number, fromBrowser: boolean) => void,
) {
  const measured = useEffectEvent(onMeasured);
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const root = document.documentElement;
    const measure = (fromBrowser: boolean) => {
      const bottom = Number.parseFloat(getComputedStyle(element).bottom) || 0;
      const space = Math.ceil(element.offsetHeight + bottom + GAP_ABOVE_PX);
      root.style.setProperty(INSTALL_CARD_SPACE, `${space}px`);
      measured(window.innerHeight - space, fromBrowser);
    };
    const remeasure = () => measure(true);
    const resizes = typeof ResizeObserver === 'function' ? new ResizeObserver(remeasure) : null;
    resizes?.observe(element);
    // The primary action moves when it, or text above it, changes size (fonts, larger text): watch
    // it and every box around it. Returns whether it found one it was not watching yet.
    const watched = new Set<Element>();
    const watchActions = () => {
      let found = false;
      for (const action of document.querySelectorAll(`[${KEEP_CLEAR_ATTRIBUTE}]`)) {
        for (let box: Element | null = action; box && box !== document.body;) {
          if (!watched.has(box)) {
            watched.add(box);
            resizes?.observe(box);
            found = true;
          }
          box = box.parentElement;
        }
      }
      return found;
    };
    watchActions();
    measure(false);
    // A primary action that turns up later (added, or marked): measured at once. MutationObserver
    // callbacks run as microtasks, before the browser paints.
    const additions =
      typeof MutationObserver === 'function'
        ? new MutationObserver(() => {
            if (watchActions()) remeasure();
          })
        : null;
    additions?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [KEEP_CLEAR_ATTRIBUTE],
    });
    window.addEventListener('resize', remeasure);
    return () => {
      resizes?.disconnect();
      additions?.disconnect();
      window.removeEventListener('resize', remeasure);
      root.style.removeProperty(INSTALL_CARD_SPACE);
    };
  }, [card]);
}

/**
 * The install popup's card (loaded only when it shows): small, at the bottom of the screen, like
 * naknav.in's (owner, 23 Dec 2026). On phones it spans the screen 12px in from the sides, 12px
 * above the bottom edge, or above the bottom tabs on the student and staff homes (the
 * `--toast-offset` lift the toasts use); from md it sits in the bottom corner, 360px wide.
 * A short title, one line of text, a pill Install button where the browser can install, and a
 * round close X; no app icon. 28px corners, a hairline border and a soft shadow, so the white card
 * reads on the dark sign-in photo and on the light pages alike.
 *
 * Shown by itself it never covers the page's primary action (the sign-in button, LB-1): where it
 * would (a phone on its side, very large text), it steps aside before it is painted (`onCovers`).
 *
 * A non-modal dialog that blocks nothing: shown by itself it takes no focus; asked for from the
 * sign-in footer it does (`takeFocus`), so a screen reader reads it out (review of #354). Escape
 * closes it like the X; if focus was inside, it goes back to where it came from (the footer's
 * "Install the app"), else to the page heading, never <body>. Logical sides only
 * (start/end), so it mirrors on a right-to-left page; it scrolls inside itself if 200% text ever
 * makes it taller than the screen.
 */
export default function InstallSheetPanel({
  variant,
  onInstall,
  onClose,
  takeFocus = false,
  onCovers,
  onShown,
}: InstallSheetPanelProps) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const dismiss = useEffectEvent(onClose);
  // Shown by itself it never covers the page's primary action (LB-1): measured before the first
  // paint, so a card that would is never seen at all.
  const steppedAside = useRef(false);
  useReservedSpace(panelRef, (clearAbove, fromBrowser) => {
    const panel = panelRef.current;
    if (!onCovers || steppedAside.current || !panel || !coversKeepClear(panel, clearAbove)) return;
    steppedAside.current = true;
    // From React's commit (as the card appears) the update is already applied before paint. From
    // the browser (turning the phone, larger text, a button that turns up later) a plain update
    // would wait for a later task, after a frame painted with the card over the button
    // (FRONTEND-2): flushSync applies it now, inside the event or observer callback, which the
    // browser runs before it paints.
    if (fromBrowser) flushSync(onCovers);
    else onCovers();
  });
  const shown = useEffectEvent(() => {
    if (!steppedAside.current) onShown?.();
  });
  useEffect(() => shown(), []);

  // Where focus came into the card from (the footer's "Install the app", a Tab from the page): it
  // goes back there when the card closes.
  const cameFrom = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    function onFocusIn(event: FocusEvent) {
      const from = event.relatedTarget;
      if (from instanceof HTMLElement && !panel?.contains(from)) cameFrom.current = from;
    }
    panel.addEventListener('focusin', onFocusIn);
    return () => panel.removeEventListener('focusin', onFocusIn);
  }, []);

  useEffect(() => {
    if (takeFocus) panelRef.current?.focus();
  }, [takeFocus]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // An Escape something else already used (a menu, a sheet) is not for us.
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      dismiss();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // Closing with focus inside (Close, Install, Escape): focus goes back where it came from, else to
  // the page, never to <body>. "Install the app" focuses itself before it asks for the card, so it
  // is where focus came from also after a tap in Safari (which does not focus a tapped button). A
  // layout effect, so this runs before the card leaves the page and takes focus with it.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    return () => {
      if (!panel?.contains(document.activeElement)) return;
      // Without scrolling: the footer button (or the heading) is where the reader was, and the
      // heading is at the top of a page that may be scrolled down (round 5, student-r4-3).
      const back = cameFrom.current;
      if (back?.isConnected) back.focus({ preventScroll: true });
      else focusMainContent({ preventScroll: true });
    };
  }, []);

  const instructions = variant === 'prompt' ? null : INSTRUCTIONS[variant];
  const prompt = instructions === null;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      // Focusable from script only (takeFocus, "Install the app" pressed again), never a Tab stop.
      tabIndex={-1}
      data-install-card=""
      className={cn(
        // Position: the bottom edge (above the bottom tabs where index.css sets --toast-offset),
        // 12px in from the sides on phones; the bottom corner from md, 24px in.
        'fixed inset-x-3 z-40 mx-auto max-w-[26rem] animate-sheet-up',
        'bottom-[calc(var(--toast-offset,0px)+0.75rem+env(safe-area-inset-bottom))]',
        'md:inset-x-auto md:end-6 md:bottom-[calc(var(--toast-offset,0px)+1.5rem+env(safe-area-inset-bottom))] md:w-[22.5rem] md:max-w-[calc(100vw-3rem)]',
        'lg:bottom-6',
        // Never taller than the space above it; scrolls inside itself at 200% text.
        'max-h-[calc(100dvh-var(--toast-offset,0px)-1.5rem-env(safe-area-inset-bottom)-env(safe-area-inset-top))] overflow-y-auto overscroll-contain',
        'md:max-h-[calc(100dvh-var(--toast-offset,0px)-3rem-env(safe-area-inset-bottom))] lg:max-h-[calc(100dvh-3rem)]',
        // Look: white, 28px corners, a hairline and a soft shadow (and a real border in high
        // contrast, which drops shadows). Every Button inside takes --radius-au: a pill.
        'rounded-[1.75rem] border border-line bg-white text-ink',
        'shadow-[0_10px_32px_rgb(20_22_26/0.20),0_2px_6px_rgb(20_22_26/0.08)] forced-colors:border-[CanvasText]',
        '[--radius-au:9999px]',
        // A size container: the layout below follows the card's width in rem, so it also
        // follows the text size (130% text, 200% zoom).
        '@container',
      )}
    >
      <div
        className={cn(
          // The text, then the X in the top corner. Install (where the browser can install) sits
          // between them on one row when the card is at least 18rem wide (every phone at normal
          // text size), else on a row of its own under the text, so the text never gets squeezed.
          'grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 py-3.5 ps-5 pe-2',
          prompt
            ? 'items-center gap-y-2.5 @2xs:grid-cols-[minmax(0,1fr)_auto_auto]'
            : 'items-start',
        )}
      >
        <div className="min-w-0 break-words">
          <h2 id={titleId} className="text-base leading-[1.375rem] font-semibold text-ink">
            Install the app
          </h2>
          {instructions ? (
            <div
              id={descriptionId}
              className="mt-1 flex flex-col gap-0.5 text-[0.8125rem] leading-[1.125rem] text-pretty text-charcoal"
            >
              <p>{instructions.line}</p>
              {instructions.hint && <p className="text-slate">{instructions.hint}</p>}
            </div>
          ) : (
            <p
              id={descriptionId}
              className="mt-0.5 text-[0.8125rem] leading-[1.125rem] text-balance text-charcoal"
            >
              Book faster from your home screen.
            </p>
          )}
        </div>

        {prompt && (
          <Button
            size="sm"
            leadingIcon={Download}
            className="col-span-2 row-start-2 shrink-0 justify-self-start @2xs:col-span-1 @2xs:col-start-2 @2xs:row-start-1"
            onClick={onInstall}
          >
            Install
          </Button>
        )}

        <button
          type="button"
          aria-label="Close"
          title="Close"
          onClick={onClose}
          className={cn(
            'col-start-2 row-start-1 inline-flex size-11 shrink-0 items-center justify-center rounded-full text-slate transition-colors hover:bg-offwhite hover:text-ink',
            // In the top corner, level with the title; on the Install row when that is one row.
            '-mt-2 self-start',
            prompt && '@2xs:col-start-3 @2xs:mt-0 @2xs:self-center',
          )}
        >
          <X aria-hidden="true" size={18} strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}
