import { type LucideIcon } from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Link, type LinkProps } from 'react-router';
import { buttonClasses, buttonIconSize, type ButtonSize, type ButtonVariant } from './buttonStyles';
import { Spinner } from './Spinner';

interface ButtonVisualProps {
  variant?: ButtonVariant;
  /** md = 48px (default), sm = 40px. */
  size?: ButtonSize;
  /** Lucide icon before the label. */
  leadingIcon?: LucideIcon;
  /** Lucide icon after the label. */
  trailingIcon?: LucideIcon;
  fullWidth?: boolean;
  children: ReactNode;
}

export interface ButtonProps extends ButtonVisualProps, Omit<ComponentProps<'button'>, 'children'> {
  /**
   * Shows a spinner, sets aria-busy and ignores clicks. Passing `loading` at all (even `false`)
   * also guards against a double tap: see `LATCH_MS`.
   */
  loading?: boolean;
}

/**
 * After a tap on a button that can show `loading`, further taps are ignored until `loading` has
 * come on and gone off again, or for this long if it never comes on (the tap only opened a
 * confirm, or a field was wrong), or until the person edits a field (an `input` or `change`
 * anywhere: that is a correction, not a double tap), or until the button renders again with
 * `loading` off a task or more after the tap. TanStack Query reports `isPending` on a
 * `setTimeout(0)` after `mutate()`, so the render with `loading` comes a task after the tap: a
 * fast second tap used to send the write twice (raters, 22 Dec 2026). The latch covers that gap;
 * once `loading` shows, it blocks clicks itself. A reply fast enough to land in the same render
 * as the pending state (a refusal) never shows `loading`; that later render frees the button as
 * it commits, so "try again" works at once.
 */
export const LATCH_MS = 300;

const EDIT_EVENTS = ['input', 'change'] as const;

/**
 * Buttons start with a verb and name the outcome ("Book this spot", "Block & cancel 5 bookings").
 * One primary button per screen.
 */
export function Button({
  variant = 'primary',
  size = 'md',
  leadingIcon: Leading,
  trailingIcon: Trailing,
  fullWidth,
  loading: loadingProp,
  disabled,
  className,
  type = 'button',
  children,
  onClick,
  'aria-disabled': ariaDisabled,
  ...props
}: ButtonProps) {
  const iconSize = buttonIconSize[size];
  const latchable = loadingProp !== undefined;
  const loading = loadingProp ?? false;
  const latched = useRef(false);
  const unlatch = useRef<(() => void) | undefined>(undefined);
  const loadingNow = useRef(loading);
  useLayoutEffect(() => {
    loadingNow.current = loading;
  }, [loading]);
  // The releases below are layout effects, so they happen in the commit that shows the result.
  // React runs passive effects (useEffect) on a later task, after handing the thread back to paint
  // and take input, so a tap on a result already on screen was ignored (a CI flake, 25 Dec 2026).
  // The action finished (or never started): taps count again.
  useLayoutEffect(() => {
    if (!loading) unlatch.current?.();
  }, [loading]);
  useEffect(() => () => unlatch.current?.(), []);
  // A task has passed since the tap (`tick`, queued before the action's own timers) and this
  // render has `loading` off: whatever the tap started has reported back.
  const ticked = useRef(false);
  useLayoutEffect(() => {
    if (latched.current && ticked.current && !loadingNow.current) unlatch.current?.();
  });

  function latch() {
    unlatch.current?.();
    latched.current = true;
    ticked.current = false;
    const tick = setTimeout(() => {
      ticked.current = true;
    }, 0);
    const release = () => {
      clearTimeout(timer);
      clearTimeout(tick);
      for (const type of EDIT_EVENTS) document.removeEventListener(type, onEdit, true);
      latched.current = false;
      unlatch.current = undefined;
    };
    // A field edited after the tap: the next tap is a new attempt (loading never came on).
    const onEdit = () => {
      if (!loadingNow.current) release();
    };
    const timer = setTimeout(onEdit, LATCH_MS);
    for (const type of EDIT_EVENTS) document.addEventListener(type, onEdit, true);
    unlatch.current = release;
  }

  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    // While loading the button stays focusable (aria-disabled, not disabled, so focus is not
    // thrown to <body>; WCAG 2.4.3); clicks, Enter and Space do nothing, and a submit button
    // does not submit its form again.
    if (loading || latched.current) {
      event.preventDefault();
      return;
    }
    if (latchable) latch();
    onClick?.(event);
  }

  return (
    <button
      type={type}
      disabled={disabled}
      aria-disabled={loading || ariaDisabled || undefined}
      aria-busy={loading || undefined}
      className={buttonClasses({ variant, size, fullWidth, className })}
      onClick={handleClick}
      {...props}
    >
      {loading ? (
        <Spinner size={iconSize} label={null} />
      ) : (
        Leading && (
          <Leading aria-hidden="true" size={iconSize} strokeWidth={2} className="shrink-0" />
        )
      )}
      <span>{children}</span>
      {Trailing && !loading && (
        <Trailing aria-hidden="true" size={iconSize} strokeWidth={2} className="shrink-0" />
      )}
    </button>
  );
}

export interface ButtonLinkProps extends ButtonVisualProps, Omit<LinkProps, 'children'> {}

/** A React Router link that looks like a Button (navigation, not actions). */
export function ButtonLink({
  variant = 'primary',
  size = 'md',
  leadingIcon: Leading,
  trailingIcon: Trailing,
  fullWidth,
  className,
  children,
  ...props
}: ButtonLinkProps) {
  const iconSize = buttonIconSize[size];
  return (
    <Link
      className={buttonClasses({
        variant,
        size,
        fullWidth,
        className: typeof className === 'string' ? className : undefined,
      })}
      {...props}
    >
      {Leading && (
        <Leading aria-hidden="true" size={iconSize} strokeWidth={2} className="shrink-0" />
      )}
      <span>{children}</span>
      {Trailing && (
        <Trailing aria-hidden="true" size={iconSize} strokeWidth={2} className="shrink-0" />
      )}
    </Link>
  );
}
