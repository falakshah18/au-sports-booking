import { useEffect, useId, useRef, type MouseEvent } from 'react';

export interface ErrorSummaryItem {
  /** DOM id of the field (or group) the error belongs to. */
  id: string;
  /** Plain text; never rendered as HTML. */
  message: string;
}

export interface ErrorSummaryProps {
  errors: ErrorSummaryItem[];
  title?: string;
  /** Increase after each failed submit: the summary takes focus when this changes (and is > 0). */
  focusSignal?: number;
}

/**
 * Error summary for multi-field forms: a focusable alert at the top of the form listing every
 * problem as a link to its field. Hidden when there are no errors. Put it before the fields.
 */
export function ErrorSummary({
  errors,
  title = 'There is a problem',
  focusSignal = 0,
}: ErrorSummaryProps) {
  const headingId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const hasErrors = errors.length > 0;

  useEffect(() => {
    if (focusSignal > 0 && hasErrors) ref.current?.focus();
  }, [focusSignal, hasErrors]);

  if (!hasErrors) return null;

  function focusField(event: MouseEvent<HTMLAnchorElement>, id: string) {
    // getElementById, not a selector: ids may contain any character.
    const field = document.getElementById(id);
    event.preventDefault();
    if (!field) return;
    field.focus();
    field.scrollIntoView?.({ block: 'center' });
  }

  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      aria-labelledby={headingId}
      className="mb-6 rounded-xl border-2 border-danger bg-white p-4"
    >
      <h2 id={headingId} className="text-lg font-bold text-danger">
        {title}
      </h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {errors.map((error) => (
          <li key={error.id}>
            <a
              href={`#${encodeURIComponent(error.id)}`}
              onClick={(event) => focusField(event, error.id)}
              className="font-semibold wrap-anywhere text-danger underline underline-offset-2"
            >
              {error.message}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
