import { Construction } from 'lucide-react';
import { Card, PageHeader } from '@/components/ui';

export interface PagePlaceholderProps {
  title: string;
  /** Wireframe screen IDs this page implements (Penpot v2: S01…, SD01…, AD01…, AM01…). */
  screens: string[];
  subtitle?: string;
}

/** Temporary page body used by the foundation; page agents replace it with the real screen. */
export function PagePlaceholder({ title, screens, subtitle }: PagePlaceholderProps) {
  return (
    <div>
      <PageHeader title={title} subtitle={subtitle} />
      <Card className="border-dashed border-line-strong">
        <div className="flex items-start gap-3">
          <Construction
            aria-hidden="true"
            size={22}
            strokeWidth={2}
            className="mt-0.5 shrink-0 text-gold-dark"
          />
          <div>
            <p className="font-semibold">This page is coming next.</p>
            <p className="mt-1 text-[0.9375rem] text-slate">
              Wireframes: {screens.length ? screens.join(', ') : 'none (follow the brief)'}
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
