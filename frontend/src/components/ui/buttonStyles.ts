import { cn } from '@/lib/cn';

export type ButtonVariant =
  'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerOutline' | 'soft' | 'success' | 'white';

export type ButtonSize = 'md' | 'sm';

const base =
  'relative inline-flex items-center justify-center gap-[9px] rounded-au font-semibold leading-tight ' +
  'transition-[background-color,border-color,color,filter] select-none text-center ' +
  'disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 ' +
  // Windows high contrast drops background colours, so a filled button lost its edge (raters,
  // 22 Dec 2026): a border in the system button-text colour there, and nothing anywhere else.
  'forced-colors:border forced-colors:border-[ButtonText]';

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-au-red text-white hover:bg-au-red-dark active:bg-au-red-dark',
  secondary: 'border border-ink bg-white text-ink hover:bg-offwhite active:bg-offwhite',
  ghost: 'bg-transparent text-au-red hover:bg-au-red-tint active:bg-au-red-tint',
  danger: 'bg-danger text-white hover:brightness-90 active:brightness-90',
  dangerOutline:
    'border border-danger bg-white text-danger hover:bg-danger-tint active:bg-danger-tint',
  soft: 'bg-au-red-tint text-au-red hover:brightness-95 active:brightness-95',
  success: 'bg-green text-white hover:brightness-110 active:brightness-110',
  white: 'bg-white text-au-red hover:bg-offwhite active:bg-offwhite',
};

/* AU Native (handoff SPEC §4.12): 2px corners, md = 52px at 16.5px, sm = 44px at 14.5px. */
const sizes: Record<ButtonSize, string> = {
  md: 'min-h-13 px-5 py-2.5 text-[1.03125rem]',
  sm: 'min-h-11 px-4 py-2 text-[0.90625rem]',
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
