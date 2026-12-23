import {
  Download,
  Ellipsis,
  EllipsisVertical,
  Share,
  SquarePlus,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import manifest from '@/assets/brand/manifest.json';
import { Button, VisuallyHidden } from '@/components/ui';
import { focusMainContent } from '@/components/ui/useFocusTrap';
import { cn } from '@/lib/cn';
import type { InstallGuide } from './platform';

export interface InstallSheetPanelProps {
  /** 'prompt': the browser can install it (one Install button); otherwise the written steps. */
  variant: 'prompt' | InstallGuide;
  /**
   * 'top': the sign-in page on phones and tablets, where the bottom holds the sign-in button; the
   * card sits over the (decorative) photo at the top instead. 'above-tabs': the student home, above
   * its bottom tabs. From lg both go to the bottom corner.
   */
  placement: 'top' | 'above-tabs';
  onInstall: () => void;
  onLater: () => void;
  /** The app's full name (the manifest's), never shortened. */
  appName?: string;
}

/** A control's name as the browser shows it, with its icon ("Share" with the share icon). */
function Control({ icon: Icon, children }: { icon?: LucideIcon; children: ReactNode }) {
  return (
    <strong className="inline-flex items-baseline gap-1 font-semibold whitespace-nowrap">
      {Icon && (
        <Icon aria-hidden="true" size={16} strokeWidth={2} className="shrink-0 self-center" />
      )}
      {children}
    </strong>
  );
}

/** "···" (Safari's and Edge's menu button on iOS), read out as "More". */
function MoreButton() {
  return (
    <>
      <Ellipsis aria-hidden="true" size={16} strokeWidth={2.25} className="inline align-[-3px]" />
      <VisuallyHidden>More</VisuallyHidden>
    </>
  );
}

const share = <Control icon={Share}>Share</Control>;
const addToHome = <Control icon={SquarePlus}>Add to Home Screen</Control>;
const notThere = (
  <>
    {' '}
    If you don&apos;t see it, tap <MoreButton /> first.
  </>
);

/** The steps for each browser without an install API. */
const STEPS: Record<InstallGuide, ReactNode[]> = {
  'ios-safari': [
    <>
      Tap {share}.{notThere}
    </>,
    <>Scroll down and tap {addToHome}.</>,
    <>
      Tap <Control>Add</Control>.
    </>,
  ],
  'ios-chrome': [
    <>Tap {share} in the address bar.</>,
    <>Scroll down and tap {addToHome}.</>,
    <>
      Tap <Control>Add</Control>.
    </>,
  ],
  'ios-edge': [
    <>
      Tap {share} in the address bar.{notThere}
    </>,
    <>Scroll down and tap {addToHome}.</>,
    <>
      Tap <Control>Add</Control>.
    </>,
  ],
  // Firefox, Opera and in-app browsers (Instagram, Facebook…) on iOS cannot add to the home screen.
  'ios-open-in-safari': [
    <>
      Open this page in <Control>Safari</Control>. In an app like Instagram, tap <MoreButton /> and
      choose <Control>Open in browser</Control>.
    </>,
    <>
      In Safari, tap {share}, then {addToHome}.
    </>,
  ],
  'android-open-in-browser': [
    <>
      Open this page in <Control>Chrome</Control>: tap{' '}
      <EllipsisVertical aria-hidden="true" size={16} className="inline align-[-3px]" />
      <VisuallyHidden>the menu</VisuallyHidden> and choose <Control>Open in Chrome</Control>.
    </>,
    <>
      Tap <Control icon={Download}>Install</Control> when it is offered.
    </>,
  ],
  'android-firefox': [
    <>
      Tap the menu <EllipsisVertical aria-hidden="true" size={16} className="inline align-[-3px]" />
      .
    </>,
    <>
      Tap <Control>Install</Control> (on some versions, <Control>Add to Home screen</Control>).
    </>,
    <>
      Tap <Control>Add automatically</Control>.
    </>,
  ],
};

/**
 * The install popup's card (loaded only when it shows). A floating card with large rounded corners
 * and pill buttons, like naknav.in's (owner, 22 Dec 2026), and no app icon: the title says it. At
 * the top of the sign-in page on phones and tablets (its sign-in button stays free), above the
 * bottom tabs on the student and staff homes, in the bottom corner from lg. A non-modal dialog:
 * it takes no focus and blocks nothing; Escape closes it like "Later", and if focus was inside when
 * it closes, focus goes back to the page heading. Logical sides only (start/end), so it mirrors on
 * a right-to-left page; it scrolls inside itself if a landscape phone or 200% text makes it taller
 * than the screen.
 */
export default function InstallSheetPanel({
  variant,
  placement,
  onInstall,
  onLater,
  appName = manifest.name,
}: InstallSheetPanelProps) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const dismiss = useEffectEvent(onLater);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      // An Escape something else already used (a menu, a sheet) is not for us.
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      dismiss();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  // Closing with focus inside (Later, Install, Escape): focus goes to the page, never to <body>.
  // A layout effect, so this runs before the card leaves the page and takes focus with it.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    return () => {
      if (panel?.contains(document.activeElement)) focusMainContent();
    };
  }, []);

  const steps = variant === 'prompt' ? null : STEPS[variant];

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className={cn(
        'fixed inset-x-3 z-40 mx-auto max-w-[26rem] animate-sheet-up',
        'md:inset-x-auto md:end-6 md:w-[24rem] md:max-w-[calc(100vw-3rem)]',
        placement === 'above-tabs'
          ? 'bottom-[calc(var(--spacing-tabbar)+0.75rem+env(safe-area-inset-bottom))] lg:bottom-6'
          : 'top-[max(0.75rem,env(safe-area-inset-top))] lg:top-auto lg:bottom-6',
      )}
    >
      <div
        className={cn(
          // 24px corners; every Button inside takes --radius-au, so they become pills.
          'overflow-y-auto overscroll-contain rounded-3xl border border-line bg-white p-5 text-ink',
          '[--radius-au:9999px]',
          'shadow-[0_12px_40px_rgb(20_22_26/0.22),0_2px_6px_rgb(20_22_26/0.08)]',
          placement === 'above-tabs'
            ? 'max-h-[calc(100dvh-var(--spacing-tabbar)-1.5rem-env(safe-area-inset-bottom))]'
            : 'max-h-[calc(100dvh-1.5rem-env(safe-area-inset-top))]',
          'lg:max-h-[calc(100dvh-3rem)]',
        )}
      >
        <div>
          <h2 id={titleId} className="text-[1.0625rem] leading-snug font-bold break-words text-ink">
            Install {appName}
          </h2>
          <p id={descriptionId} className="mt-1 text-[0.9375rem] leading-snug text-charcoal">
            Get the best experience by adding the app to your home screen.
          </p>
        </div>

        {steps && (
          <ol
            aria-label="How to add it to your home screen"
            className="mt-4 flex list-none flex-col gap-2.5 border-t border-line pt-4 text-[0.9375rem] leading-snug"
          >
            {steps.map((step, index) => (
              <li key={index} className="flex items-start gap-2.5">
                <span
                  aria-hidden="true"
                  className="mt-px inline-flex size-[1.375rem] shrink-0 items-center justify-center rounded-full bg-au-red-tint text-[0.8125rem] font-bold text-au-red"
                >
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1">{step}</span>
              </li>
            ))}
          </ol>
        )}

        <div className="mt-4 flex items-center gap-2">
          {variant === 'prompt' ? (
            <>
              <Button size="sm" leadingIcon={Download} className="flex-1" onClick={onInstall}>
                Install
              </Button>
              <Button size="sm" variant="ghost" onClick={onLater}>
                Later
              </Button>
            </>
          ) : (
            <Button size="sm" variant="secondary" fullWidth onClick={onLater}>
              Got it
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
