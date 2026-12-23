import { X } from 'lucide-react';
import { useId, type ReactNode } from 'react';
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
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="rounded-au border border-line bg-white p-5 shadow-sm"
    >
      <div className="mb-4 flex items-start justify-between gap-3">
        <h2 id={titleId} className="font-display text-2xl font-semibold text-charcoal">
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
