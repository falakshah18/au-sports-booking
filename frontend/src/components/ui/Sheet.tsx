import { X } from 'lucide-react';
import { useId, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import { IconButton } from './IconButton';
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
  className?: string;
}

const sizes = { sm: 'md:max-w-sm', md: 'md:max-w-lg', lg: 'md:max-w-2xl' } as const;

/**
 * Bottom sheet on phones (<768px), centred dialog on larger screens.
 * Focus is trapped inside, Esc closes, background is marked aria-modal and covered by a scrim.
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
  className,
}: SheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useFocusTrap(panelRef, { onEscape: onClose, initialFocusRef });

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-6">
      {/* Scrim: pointer-only shortcut; keyboard users close with Esc or the close button. */}
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div className="absolute inset-0 animate-fade-in bg-ink/55" onClick={onClose} />
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cn(
          'relative flex max-h-[92dvh] w-full animate-sheet-up flex-col overflow-hidden bg-white shadow-xl',
          'rounded-t-2xl md:rounded-2xl',
          sizes[size],
          className,
        )}
      >
        <div
          aria-hidden="true"
          className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-line-strong md:hidden"
        />
        <div className="flex items-start gap-3 px-5 pt-3 pb-2 md:px-6 md:pt-5">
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
        {children && <div className="flex-1 overflow-y-auto px-5 pb-4 md:px-6">{children}</div>}
        {footer && (
          <div className="flex flex-col gap-2 border-t border-line px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:flex-row-reverse md:justify-start md:px-6">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
