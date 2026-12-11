import { type LucideIcon } from 'lucide-react';
import { type ComponentProps, type ReactNode } from 'react';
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
  /** Shows a spinner, sets aria-busy and blocks clicks. */
  loading?: boolean;
}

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
  loading = false,
  disabled,
  className,
  type = 'button',
  children,
  ...props
}: ButtonProps) {
  const iconSize = buttonIconSize[size];
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={buttonClasses({ variant, size, fullWidth, className })}
      {...props}
    >
      {loading ? (
        <Spinner size={iconSize} label={null} />
      ) : (
        Leading && <Leading aria-hidden="true" size={iconSize} strokeWidth={2} />
      )}
      <span>{children}</span>
      {Trailing && !loading && <Trailing aria-hidden="true" size={iconSize} strokeWidth={2} />}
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
      {Leading && <Leading aria-hidden="true" size={iconSize} strokeWidth={2} />}
      <span>{children}</span>
      {Trailing && <Trailing aria-hidden="true" size={iconSize} strokeWidth={2} />}
    </Link>
  );
}
