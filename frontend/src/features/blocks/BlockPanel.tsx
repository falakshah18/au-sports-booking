import { X } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { IconButton } from '@/components/ui';

/** Desktop side panel next to "Coming up" (AD04): title, close button, scrollable body. */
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
      className="rounded-au border border-line bg-white p-5 shadow-sm lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7.5rem)] lg:overflow-y-auto"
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
