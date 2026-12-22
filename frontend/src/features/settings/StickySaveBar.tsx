import { Check, CircleAlert, Pencil } from 'lucide-react';
import { Button } from '@/components/ui';

export interface StickySaveBarProps {
  /** Shown only when > 0. */
  count: number;
  /** "rule" → "You changed 1 rule" / "You changed 3 rules". */
  noun: string;
  onSave: () => void;
  onDiscard: () => void;
  saving?: boolean;
  /** Why Save is off (a rule is invalid), shown in place of the count. */
  blockedReason?: string;
}

/**
 * Sticky save bar (components.md `<StickySaveBar>`): appears only when something has changed.
 * Sits above the mobile bottom tabs and to the right of the desktop sidebar. Renders a spacer so
 * the last row of the page is never hidden behind it.
 */
export function StickySaveBar({
  count,
  noun,
  onSave,
  onDiscard,
  saving,
  blockedReason,
}: StickySaveBarProps) {
  if (count <= 0) return null;
  return (
    <>
      <div aria-hidden="true" className="h-24" />
      <div
        role="region"
        aria-label="Unsaved changes"
        className="fixed inset-x-0 bottom-[calc(var(--spacing-tabbar)+env(safe-area-inset-bottom))] z-20 border-t border-line bg-white shadow-[0_-4px_16px_rgb(0_0_0/0.06)] lg:bottom-0 lg:left-sidebar"
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-3 lg:px-8">
          <p className="flex flex-1 items-center gap-2 font-semibold text-ink" aria-live="polite">
            {blockedReason ? (
              <>
                <CircleAlert
                  aria-hidden="true"
                  size={18}
                  strokeWidth={2}
                  className="shrink-0 text-danger"
                />
                <span className="text-danger">{blockedReason}</span>
              </>
            ) : (
              <>
                <Pencil aria-hidden="true" size={18} strokeWidth={2} className="text-gold-dark" />
                You changed {count} {count === 1 ? noun : `${noun}s`}
              </>
            )}
          </p>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={onDiscard} disabled={saving}>
              Discard
            </Button>
            <Button
              size="sm"
              leadingIcon={Check}
              onClick={onSave}
              loading={saving}
              disabled={Boolean(blockedReason)}
            >
              Save changes
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
