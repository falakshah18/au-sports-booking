import { Link } from 'react-router';
import { useSession } from '@/auth/useSession';
import { Banner, ButtonLink } from '@/components/ui';
import { useMeRecheck } from './queries';
import { NoticeRow, NoticeRows, NoticeSheet } from './Notice';
import { NOTICE_LINK } from './noticeCopy';
import { formatSentAt } from './sentAt';

/**
 * S04: waiting for approval. Moves on by itself once approved.
 *
 * 21 Dec 2026: kept to the minimum a waiting student needs: where things stand, how long it takes,
 * where the answer will arrive, and a way to fix a wrong photo. Set as one formal notice (white
 * sheet, AU Red top rule, the Sports Office named), like a letter from the University.
 */
export default function PendingPage() {
  const { me } = useSession();
  // Re-check GET /me every 30 s and on focus: once approved, the guard sends the student to /book.
  useMeRecheck();
  if (!me) return null;

  return (
    <div>
      <NoticeSheet
        title="We're checking your ID"
        lede="Each ID card is reviewed by hand, usually within a few working days."
      >
        <NoticeRows>
          {me.id_card_uploaded_at && (
            <NoticeRow label="Submitted">{formatSentAt(me.id_card_uploaded_at)}</NoticeRow>
          )}
          <NoticeRow label="Decision sent to">{me.email}</NoticeRow>
        </NoticeRows>
        <p className="mt-6 text-[0.9375rem] text-slate">
          Sent the wrong photo?{' '}
          <Link to="/onboarding/photos" className={NOTICE_LINK}>
            Change my photos
          </Link>
        </p>
      </NoticeSheet>

      {/* #150: the terms changed after this student sent their photos. Approval does not wait for
          it (open item 23, 19 Dec 2026), but booking does: they agree on /terms, keeping their
          photos and place in the queue (16 Dec 2026, #86). */}
      {me.terms?.must_accept && (
        <Banner
          tone="warn"
          className="mt-5"
          title="The terms and conditions have changed"
          text="Agree to the new version before your first booking. You keep your place in the queue and don't need to send your photos again."
          action={
            <ButtonLink to="/terms" size="sm" variant="secondary">
              Agree to the new terms
            </ButtonLink>
          }
        />
      )}
    </div>
  );
}
