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

const tones = {
  red: 'bg-au-red-tint text-au-red',
  green: 'bg-green-tint text-green',
  gold: 'bg-gold-tint text-gold-dark',
} as const;

/** "Needs you now" card (AD01, AD10, AM01): icon, one plain sentence and exactly one button. */
export function TaskCard({ icon: Icon, tone, title, text, action }: TaskCardProps) {
  return (
    <Card as="li" padding="lg" className="flex min-w-0 flex-col">
      <div className="flex items-center gap-3 md:block">
        <span
          className={cn(
            'flex size-12 shrink-0 items-center justify-center rounded-full md:mb-3 md:size-11',
            tones[tone],
          )}
        >
          <Icon aria-hidden="true" size={22} strokeWidth={2} />
        </span>
        <h3 className="min-w-0 text-lg leading-snug font-bold break-words text-ink md:text-xl">
          {title}
        </h3>
      </div>
      <p className="mt-2 flex-1 text-[0.9375rem] break-words text-slate md:text-base">{text}</p>
      <div className="mt-4">
        <ButtonLink
          to={action.to}
          variant={action.variant ?? 'secondary'}
          trailingIcon={ArrowRight}
          className="w-full md:w-auto"
        >
          {action.label}
        </ButtonLink>
      </div>
    </Card>
  );
}
