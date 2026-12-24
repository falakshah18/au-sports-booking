import { X } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { IconButton } from '@/components/ui';

/**
 * The Cancel / save row of a form in the panel: on desktop it sticks to the bottom of the window,
 * so "Block court" is never hidden below the fold (SAD-07, 1280 x 800). The negative margins reach
 * the panel's edges; the white fill covers what scrolls under it.
 */
export const PANEL_ACTIONS =
  'flex flex-col-reverse gap-2 sm:flex-row sm:justify-end lg:sticky lg:bottom-0 lg:z-10 lg:-mx-5 lg:-mb-5 lg:border-t lg:border-line lg:bg-white lg:px-5 lg:py-4';

/**
 * Desktop side panel next to "Coming up" (AD04): title, close button, body. It scrolls with the
 * page: it used to be a sticky box with its own scroll (max height 100dvh - 7.5rem) that started
 * about 210 px down, so its bottom and its buttons sat below an 800 px window (SAD-07).
 */
export function BlockPanel({
  title,
  onClose,
  returnFocusTo,
  fallbackFocusTo,
  children,
}: {
  title: string;
  onClose: () => void;
  /** The control that opened the panel: focus returns to it when the panel closes. */
  returnFocusTo?: RefObject<HTMLElement | null>;
  /** Where focus goes when the panel opened itself and has no trigger (e.g. a phone layout). */
  fallbackFocusTo?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const titleId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previouslyFocused.current = document.activeElement as HTMLElement | null;
    const returnTarget = returnFocusTo?.current;
    const fallbackTarget = fallbackFocusTo?.current;
    headingRef.current?.focus();
    return () => {
      // Only if focus went with the panel (to <body>): a click on another card's Edit, which
      // replaces the New block panel, keeps its own focus (it was moved to "New block", and an
      // edit closed later sent focus there too; review of #354, round 3).
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      const target = [returnTarget, previouslyFocused.current, fallbackTarget].find(
        (element): element is HTMLElement =>
          !!element && element !== document.body && element.isConnected,
      );
      target?.focus();
    };
  }, [returnFocusTo, fallbackFocusTo]);

  /**
   * Escape closes the panel only when it comes from inside it (focus in the panel) and nothing in
   * it used the key. It took every Escape on the page: one that closed the Remove sheet (round 4,
   * staff-r3-5) or the user menu (round 5, staff-r4-6) closed the panel too, and what was typed
   * was lost. A sheet opened from inside is a portal: its keys are not the panel's either.
   */
  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    onClose();
  }

  return (
    // The keys of the panel's own controls bubble here; it is not a control itself.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      onKeyDown={onKeyDown}
      aria-labelledby={titleId}
      className="rounded-au border border-line bg-white p-5 shadow-sm"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <h2
          ref={headingRef}
          id={titleId}
          tabIndex={-1}
          className="font-display text-2xl font-semibold text-charcoal outline-none"
        >
          {title}
        </h2>
        <IconButton
          icon={X}
          label={`Close ${title.toLowerCase()}`}
          onClick={onClose}
          className="-mt-1 -mr-2"
        />
      </div>
      {children}
    </section>
  );
}

/** Numbered question heading ("1 Which courts?"). */
export function QuestionHeading({ number, children }: { number: number; children: ReactNode }) {
  return (
    <h3 className="mb-3 flex items-center gap-3 font-semibold text-ink">
      <span
        aria-hidden="true"
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-au-red text-sm font-semibold text-white"
      >
        {number}
      </span>
      {children}
    </h3>
  );
}
