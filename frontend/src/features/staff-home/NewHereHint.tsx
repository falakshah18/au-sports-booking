import { ChevronRight, CircleHelp } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Banner } from '@/components/ui';

const KEY_PREFIX = 'au-staff-new-here-dismissed:';

function isDismissed(userId: string): boolean {
  try {
    return localStorage.getItem(KEY_PREFIX + userId) === 'true';
  } catch {
    return false;
  }
}

function rememberDismissed(userId: string): void {
  try {
    localStorage.setItem(KEY_PREFIX + userId, 'true');
  } catch {
    // Private mode: the hint just comes back next time.
  }
}

export interface NewHereHintProps {
  userId: string;
  text: string;
  /** Guide on Help & how-to to open (anchor id), e.g. 'check-id'. */
  guideId?: string;
}

/** One-time, dismissable "New here?" hint (no slideshow tours). Remembered per staff member. */
export function NewHereHint({ userId, text, guideId }: NewHereHintProps) {
  const [dismissed, setDismissed] = useState(() => isDismissed(userId));
  if (dismissed) return null;
  return (
    <Banner
      tone="gold"
      icon={CircleHelp}
      title="New here?"
      text={text}
      onDismiss={() => {
        rememberDismissed(userId);
        setDismissed(true);
      }}
      action={
        <Link
          to={guideId ? `/admin/help#${guideId}` : '/admin/help'}
          className="inline-flex min-h-11 items-center gap-1 font-semibold text-gold-dark hover:underline"
        >
          Read the 2-minute guide
          <ChevronRight aria-hidden="true" size={18} strokeWidth={2} />
        </Link>
      }
    />
  );
}
