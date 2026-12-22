import { Scan, ScanText, SunDim, type LucideIcon } from 'lucide-react';

interface Tip {
  icon: LucideIcon;
  short: string;
  long: string;
}

/** components.md `<PhotoTips>`: all 4 corners, text readable, no glare. */
const TIPS: Tip[] = [
  { icon: Scan, short: 'All 4 corners', long: 'Fit all 4 corners in the frame' },
  { icon: ScanText, short: 'Text readable', long: 'Hold steady until the text is sharp' },
  { icon: SunDim, short: 'No glare', long: 'Avoid glare from lights or windows' },
];

/**
 * Compact row of three tips shown before the photo tiles (S03): a quiet strip between two hairline
 * rules rather than a card, so the two ID card slots stay the focus.
 */
export function PhotoTipsRow() {
  return (
    <section aria-label="Photo tips" className="border-y border-line py-3">
      <ul className="grid grid-cols-3 gap-2">
        {TIPS.map(({ icon: Icon, short }) => (
          <li key={short} className="flex flex-col items-center gap-1.5 text-center">
            <Icon aria-hidden="true" size={22} strokeWidth={1.75} className="text-au-red" />
            <span className="text-[0.875rem] leading-tight font-medium text-charcoal">{short}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
