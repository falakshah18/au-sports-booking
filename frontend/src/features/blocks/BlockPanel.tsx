import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode, type RefObject } from 'react';
import { IconButton } from '@/components/ui';

/** Desktop side panel next to "Coming up" (AD04): title, close button, scrollable body. */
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
      const target = [returnTarget, previouslyFocused.current, fallbackTarget].find(
        (element): element is HTMLElement =>
          !!element && element !== document.body && element.isConnected,
      );
      target?.focus();
    };
  }, [returnFocusTo, fallbackFocusTo]);

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <section
      aria-labelledby={titleId}
      className="rounded-au border border-line bg-white p-5 shadow-sm lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7.5rem)] lg:overflow-y-auto"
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
