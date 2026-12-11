import { type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface CardProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  as?: 'div' | 'section' | 'article' | 'li' | 'aside';
  padding?: 'none' | 'sm' | 'md' | 'lg';
  /** Hover/press affordance for cards that contain a single link/button covering them. */
  interactive?: boolean;
  children: ReactNode;
}

const paddings = { none: '', sm: 'p-3', md: 'p-4 md:p-5', lg: 'p-5 md:p-6' } as const;

/** White surface with a hairline border. */
export function Card({
  as: Component = 'div',
  padding = 'md',
  interactive = false,
  className,
  children,
  ...props
}: CardProps) {
  return (
    <Component
      className={cn(
        'rounded-xl border border-line bg-white',
        paddings[padding],
        interactive && 'transition-colors hover:border-line-strong hover:bg-offwhite/40',
        className,
      )}
      {...props}
    >
      {children}
    </Component>
  );
}
