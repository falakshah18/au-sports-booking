import { useSession } from '@/auth/useSession';
import { ButtonLink } from '@/components/ui';
import { renewalEvery } from '@/lib/renewal';
import { formatLongDate, istDateTime } from '@/lib/time';
import { NoticeRow, NoticeRows, NoticeSheet } from './Notice';

const PHOTOS_PATH = '/onboarding/photos';

const dayMonth = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'long',
});

/**
 * S13: access ended. Says when, what happened to bookings, and leads into the renewal.
 *
 * 21 Dec 2026: set as the shared formal notice (`Notice.tsx`). One action only: a renewal starts
 * with the terms (ADR-014, 18 Dec 2026), so while they still need agreeing the button goes there;
 * otherwise straight to the photos. Staff renewing at the desk take the agreement already on file
 * (product owner, 19 Dec 2026).
 */
export default function ReverifyPage() {
  const { me } = useSession();
  if (!me) return null;
  // `expired_on` (#43) is `verified_until` while EXPIRED; the fallback covers a stale cached /me.
  const endedOn = me.expired_on ?? me.verified_until;
  const cancelledCount = me.cancelled_after_expiry_count;
  const termsFirst = Boolean(me.terms?.must_accept);

  return (
    <NoticeSheet
      title="Time to renew your ID check"
      lede={`ID checks are renewed ${renewalEvery(me.settings.verification_validity_months)}, so that the courts stay available to current members of the University.`}
    >
      <NoticeRows>
        <NoticeRow label="Access ended">
          {endedOn ? (
            <time dateTime={endedOn}>{formatLongDate(endedOn)}</time>
          ) : (
            'Your booking access has ended'
          )}
        </NoticeRow>
        {cancelledCount > 0 && endedOn && (
          <NoticeRow label="Bookings">
            Bookings after {dayMonth.format(new Date(istDateTime(endedOn, '12:00')))} were cancelled
          </NoticeRow>
        )}
      </NoticeRows>

      <p className="mt-6 text-[0.9375rem] leading-relaxed text-charcoal">
        {termsFirst
          ? 'Agree to the terms and conditions, then photograph both sides of your ID card. '
          : 'Photograph both sides of your ID card. '}
        It takes about a minute, and approval usually follows within a few working days.
      </p>
      {/* The gate sends them on to the photos once they agree (`?next=`), not back here. */}
      <ButtonLink
        to={termsFirst ? `/terms?next=${encodeURIComponent(PHOTOS_PATH)}` : PHOTOS_PATH}
        className="mt-6 w-full sm:w-auto"
      >
        {termsFirst ? 'Read and agree to the terms' : 'Renew my ID check'}
      </ButtonLink>
    </NoticeSheet>
  );
}
