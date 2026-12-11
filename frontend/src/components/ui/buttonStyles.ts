import { cn } from '@/lib/cn';

export type ButtonVariant =
  'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerOutline' | 'soft' | 'success' | 'white';

export type ButtonSize = 'md' | 'sm';

const base =
  'relative inline-flex items-center justify-center gap-2 rounded-lg font-semibold leading-tight ' +
  'transition-[background-color,border-color,color,filter] select-none text-center ' +
  'disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-au-red text-white hover:bg-au-red-dark active:bg-au-red-dark',
  secondary: 'border border-line-strong bg-white text-ink hover:bg-offwhite active:bg-offwhite',
  ghost: 'bg-transparent text-au-red hover:bg-au-red-tint active:bg-au-red-tint',
  danger: 'bg-danger text-white hover:brightness-90 active:brightness-90',
  dangerOutline:
    'border border-danger bg-white text-danger hover:bg-danger-tint active:bg-danger-tint',
  soft: 'bg-au-red-tint text-au-red hover:brightness-95 active:brightness-95',
  success: 'bg-green text-white hover:brightness-110 active:brightness-110',
  white: 'bg-white text-au-red hover:bg-offwhite active:bg-offwhite',
};

/* md = 48px; sm = 40px visual with an invisible hit area extended to 44px. */
const sizes: Record<ButtonSize, string> = {
  md: 'min-h-12 px-5 py-2.5 text-base',
  sm: "min-h-10 px-4 py-2 text-[0.9375rem] before:absolute before:inset-x-0 before:-inset-y-0.5 before:content-['']",
};

export const buttonIconSize: Record<ButtonSize, number> = { md: 20, sm: 18 };

export interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}

/** Class string for anything that should look like a Button (links, labels). */
export function buttonClasses({
  variant = 'primary',
  size = 'md',
  fullWidth = false,
  className,
}: ButtonStyleOptions = {}): string {
  return cn(base, variants[variant], sizes[size], fullWidth && 'w-full', className);
}
