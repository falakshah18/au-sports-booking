import { type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface ActionBarProps {
  /** The screen's one main button. */
  children: ReactNode;
  /** Small line under the button ("Usually approved within 1 working day"). */
  note?: ReactNode;
}

/**
 * White bar pinned to the bottom of the screen holding the page's one main action (S02–S04,
 * S11, S13). Renders a spacer first so the end of the page can scroll clear of the bar.
 */
export function ActionBar({ children, note }: ActionBarProps) {
  return (
    <>
      <div aria-hidden="true" className={cn(note ? 'h-32' : 'h-24')} />
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-white">
        <div className="mx-auto max-w-xl px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {children}
          {note && (
            <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-[0.9375rem] text-slate">
              {note}
            </p>
          )}
        </div>
      </div>
    </>
  );
}
