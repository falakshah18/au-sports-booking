import { type LucideIcon } from 'lucide-react';
import { type ComponentProps } from 'react';
import { cn } from '@/lib/cn';

export type IconButtonVariant = 'ghost' | 'secondary' | 'primary' | 'onDark';

export interface IconButtonProps extends Omit<ComponentProps<'button'>, 'children' | 'aria-label'> {
  icon: LucideIcon;
  /** Required accessible name (icon-only buttons must have one). Also shown as a tooltip. */
  label: string;
  variant?: IconButtonVariant;
  /** md = 44px (default), sm = 36px visual with a 44px hit area. */
  size?: 'md' | 'sm';
}

const variants: Record<IconButtonVariant, string> = {
  ghost: 'text-slate hover:bg-offwhite hover:text-ink',
  secondary: 'border border-line-strong bg-white text-ink hover:bg-offwhite',
  primary: 'bg-au-red text-white hover:bg-au-red-dark',
  onDark: 'text-white hover:bg-white/15',
};

export function IconButton({
  icon: Icon,
  label,
  variant = 'ghost',
  size = 'md',
  className,
  type = 'button',
  title,
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={title ?? label}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-lg transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-40',
        size === 'md' ? 'size-11' : "size-9 before:absolute before:-inset-1 before:content-['']",
        variants[variant],
        className,
      )}
      {...props}
    >
      <Icon aria-hidden="true" size={size === 'md' ? 22 : 18} strokeWidth={2} />
    </button>
  );
}
