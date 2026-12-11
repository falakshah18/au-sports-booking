import { Image as ImageIcon, Scan, ZoomIn, type LucideIcon } from 'lucide-react';
import { Card } from '@/components/ui';

interface Tip {
  icon: LucideIcon;
  short: string;
  long: string;
}

/** components.md `<PhotoTips>`: all 4 corners, text readable, no glare. */
const TIPS: Tip[] = [
  { icon: Scan, short: 'All 4 corners', long: 'Fit all 4 corners in the frame' },
  { icon: ZoomIn, short: 'Text readable', long: 'Hold steady until the text is sharp' },
  { icon: ImageIcon, short: 'No glare', long: 'Avoid glare from lights or windows' },
];

/** Compact row of three tips shown before the photo tiles (S03). */
export function PhotoTipsRow() {
  return (
    <Card padding="sm" as="section" aria-label="Photo tips">
      <ul className="grid grid-cols-3 gap-2">
        {TIPS.map(({ icon: Icon, short }) => (
          <li key={short} className="flex flex-col items-center gap-1 py-1 text-center">
            <Icon aria-hidden="true" size={26} strokeWidth={2} className="text-green" />
            <span className="text-[0.9375rem] leading-tight font-semibold text-charcoal">
              {short}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** "For a quick approval" list with full sentences (S11). */
export function PhotoTipsList({ title = 'For a quick approval' }: { title?: string }) {
  return (
    <Card as="section" padding="lg" aria-labelledby="photo-tips-title">
      <h2 id="photo-tips-title" className="text-lg font-bold text-ink">
        {title}
      </h2>
      <ul className="mt-3 flex flex-col gap-3">
        {TIPS.map(({ icon: Icon, long }) => (
          <li key={long} className="flex items-center gap-3 text-[1.0625rem] text-ink">
            <Icon aria-hidden="true" size={24} strokeWidth={2} className="shrink-0 text-green" />
            {long}
          </li>
        ))}
      </ul>
    </Card>
  );
}
