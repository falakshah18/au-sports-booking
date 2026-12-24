import { Check, CircleAlert, Pencil } from 'lucide-react';
import { Button } from '@/components/ui';
import { KeepFocus } from '@/components/ui/KeepFocus';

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
 * Sits above the mobile bottom tabs and to the right of the desktop sidebar, lined up with the
 * page's content edges. Renders a spacer so the last row of the page is never hidden behind it.
 *
 * Raters, 22 Dec 2026: on phones the message has its own row above two equal buttons (the reason
 * used to squeeze into 4 lines beside them at 360 px); on a short screen (max-height 500px, e.g.
 * 400% zoom at 320 x 225) the bar is part of the page, at its end, instead of covering what is
 * left of the screen together with the app bar and tabs (WCAG 2.4.11 / 1.4.10). `data-action-bar`
 * lifts toasts above it; `data-save-bar` widens the page's scroll padding so a focused field is
 * never under it (index.css).
 *
 * Review of #354, round 4: Save and Discard are aria-disabled when off, not `disabled`: a refetch
 * that shows a colleague's save turns Save off while it may have focus, and a disabled button
 * drops focus to <body>. They stay focusable, read as unavailable, and a tap does nothing. The
 * bar going away (the last change set back, or saved elsewhere) with focus in it moves focus to
 * the page heading.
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
  const blocked = Boolean(blockedReason);
  return (
    <KeepFocus focusTarget={() => null}>
      <div aria-hidden="true" className="h-32 sm:h-24 [@media(max-height:500px)]:hidden" />
      <div
        role="region"
        aria-label="Unsaved changes"
        data-action-bar=""
        data-save-bar=""
        className={[
          'fixed inset-x-0 bottom-[calc(var(--spacing-tabbar)+env(safe-area-inset-bottom))] z-20 border-t border-line bg-white shadow-[0_-4px_16px_rgb(0_0_0/0.06)] lg:bottom-0 lg:left-sidebar',
          // On a screen this short (a phone held sideways, 400% zoom) the bar joins the page.
          '[@media(max-height:500px)]:static [@media(max-height:500px)]:mt-6 [@media(max-height:500px)]:rounded-au [@media(max-height:500px)]:border [@media(max-height:500px)]:shadow-none',
        ].join(' ')}
      >
        <div className="py-3 pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))] lg:px-10 [@media(max-height:500px)]:px-4">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2">
            <p
              className="flex min-w-0 basis-full items-start gap-2 font-semibold text-ink sm:flex-1 sm:basis-0 sm:items-center"
              aria-live="polite"
            >
              {blockedReason ? (
                <>
                  <CircleAlert
                    aria-hidden="true"
                    size={18}
                    strokeWidth={2}
                    className="mt-0.5 shrink-0 text-danger sm:mt-0"
                  />
                  <span className="text-danger">{blockedReason}</span>
                </>
              ) : (
                <>
                  <Pencil
                    aria-hidden="true"
                    size={18}
                    strokeWidth={2}
                    className="mt-0.5 shrink-0 text-gold-dark sm:mt-0"
                  />
                  You changed {count} {count === 1 ? noun : `${noun}s`}
                </>
              )}
            </p>
            <div className="flex w-full gap-2 sm:w-auto">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (!saving) onDiscard();
                }}
                aria-disabled={saving || undefined}
                className="flex-1 sm:flex-none"
              >
                Discard
              </Button>
              <Button
                size="sm"
                leadingIcon={Check}
                onClick={() => {
                  if (!blocked) onSave();
                }}
                loading={saving ?? false}
                aria-disabled={blocked || undefined}
                className="flex-1 sm:flex-none"
              >
                Save changes
              </Button>
            </div>
          </div>
        </div>
      </div>
    </KeepFocus>
  );
}
