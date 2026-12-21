import { ArrowRight, type LucideIcon } from 'lucide-react';
import { type ReactNode } from 'react';
import { ButtonLink, Card, type ButtonVariant } from '@/components/ui';
import { cn } from '@/lib/cn';

export interface TaskCardProps {
  icon: LucideIcon;
  tone: 'red' | 'green' | 'gold';
  title: ReactNode;
  text: ReactNode;
  /** The card's one button (a link to the page where the task is done). */
  action: { label: string; to: string; variant?: ButtonVariant };
}

const iconTones = {
  red: 'text-au-red',
  green: 'text-charcoal',
  gold: 'text-charcoal',
} as const;

/**
 * "Needs you now" card (AD01, AD10, AM01): a small line icon beside the title, one plain sentence
 * and exactly one button. Red tasks carry an AU Red rule along the top; the rest stay neutral.
 */
export function TaskCard({ icon: Icon, tone, title, text, action }: TaskCardProps) {
  return (
    <Card
      as="li"
      padding="lg"
      className={cn('flex min-w-0 flex-col', tone === 'red' && 'border-t-2 border-t-au-red')}
    >
      <div className="flex items-start gap-2.5">
        <Icon
          aria-hidden="true"
          size={19}
          strokeWidth={1.75}
          className={cn('mt-[3px] shrink-0', iconTones[tone])}
        />
        <h3 className="min-w-0 text-[1.0625rem] leading-snug font-semibold break-words text-ink">
          {title}
        </h3>
      </div>
      <p className="mt-2 flex-1 text-[0.9375rem] leading-[1.5] break-words text-slate">{text}</p>
      <div className="mt-5">
        <ButtonLink
          to={action.to}
          variant={action.variant ?? 'secondary'}
          size="sm"
          trailingIcon={ArrowRight}
          className="w-full md:w-auto"
        >
          {action.label}
        </ButtonLink>
      </div>
    </Card>
  );
}
