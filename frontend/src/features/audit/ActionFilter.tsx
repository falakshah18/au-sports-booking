import { ChevronDown, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button, Checkbox } from '@/components/ui';
import { cn } from '@/lib/cn';
import { ACTION_GROUPS, actionLabel } from './auditCopy';

/**
 * The Activity log's "What" filter: pick several kinds of change (G33: sent as repeated
 * `action_type`, meaning any of them). A button opens grouped checkboxes in the page flow (no
 * floating popover, so it works the same on a phone); each chosen kind shows as a removable chip.
 */
export function ActionFilter({
  value,
  onChange,
}: {
  value: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const chosen = new Set(value);
  const summary =
    value.length === 0
      ? 'All changes'
      : value.length === 1
        ? actionLabel(value[0])
        : `${value.length} kinds of change`;

  function toggle(action: string, on: boolean) {
    const next = new Set(chosen);
    if (on) next.add(action);
    else next.delete(action);
    // Keep the order of the groups, so the query (and its cache key) doesn't depend on click order.
    onChange(ACTION_GROUPS.flatMap((g) => g.actions).filter((a) => next.has(a)));
  }

  function close() {
    setOpen(false);
    buttonRef.current?.focus();
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5 sm:col-span-2 lg:col-span-2">
      <span aria-hidden="true" className="font-semibold text-ink">
        What
      </span>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`What: ${summary}`}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-12 w-full items-center justify-between gap-2 rounded-lg border border-line-strong bg-white px-3.5 text-left text-ink hover:border-charcoal"
      >
        <span className="truncate">{summary}</span>
        <ChevronDown
          aria-hidden="true"
          size={20}
          className={cn('shrink-0 text-slate transition-transform', open && 'rotate-180')}
        />
      </button>

      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Chosen kinds of change">
          {value.map((action) => (
            <li key={action}>
              <button
                type="button"
                onClick={() => toggle(action, false)}
                aria-label={`Remove ${actionLabel(action)}`}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-au-red/30 bg-au-red-tint px-3 text-sm font-semibold text-au-red hover:border-au-red"
              >
                {actionLabel(action)}
                <X aria-hidden="true" size={14} strokeWidth={2.5} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {open && (
        // Escape closes the panel and returns focus to its button (a keyboard nicety).
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <div
          id={panelId}
          role="group"
          aria-label="Kinds of change"
          className="rounded-xl border border-line bg-white p-3 shadow-sm"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              close();
            }
          }}
        >
          <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
            {ACTION_GROUPS.map((group) => (
              <fieldset key={group.label} className="min-w-0">
                <legend className="text-sm font-semibold tracking-wide text-slate uppercase">
                  {group.label}
                </legend>
                {group.actions.map((action) => (
                  <Checkbox
                    key={action}
                    label={actionLabel(action)}
                    checked={chosen.has(action)}
                    onChange={(e) => toggle(action, e.target.checked)}
                  />
                ))}
              </fieldset>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap justify-end gap-2 border-t border-line pt-3">
            {value.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => onChange([])}>
                Any kind
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={close}>
              Done
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
