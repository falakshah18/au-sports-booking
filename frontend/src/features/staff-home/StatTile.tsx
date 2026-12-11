import { type LucideIcon } from 'lucide-react';
import { Card } from '@/components/ui';

export interface StatTileProps {
  icon: LucideIcon;
  label: string;
  value: number;
  /** Plain-language subtitle ("playing right now"). */
  subtitle: string;
}

/** One number with a label and a plain-language subtitle (AD01 "Right now"). */
export function StatTile({ icon: Icon, label, value, subtitle }: StatTileProps) {
  return (
    <Card as="li" padding="md">
      <p className="flex items-center gap-2 text-[0.9375rem] text-slate">
        <Icon aria-hidden="true" size={18} strokeWidth={2} className="shrink-0" />
        {label}
      </p>
      <p className="mt-1 text-3xl leading-tight font-bold text-ink tabular-nums">{value}</p>
      <p className="mt-0.5 text-sm text-slate">{subtitle}</p>
    </Card>
  );
}
