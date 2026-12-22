import { maySendPhotos } from '@/auth/stage';
import { useSession } from '@/auth/useSession';
import { ButtonLink } from '@/components/ui';
import { NoticeQuote, NoticeRow, NoticeRows, NoticeSheet } from './Notice';
import { NOTICE_LINK, SPORTS_OFFICE_EMAIL, SPORTS_OFFICE_PLACE } from './noticeCopy';

/**
 * S11: photos not accepted. Quotes the staff reason and sends the student back to the photos page.
 * When staff rejected the ID or stopped access without allowing new photos
 * (`rejection.allow_reupload` false, decision H16), it asks them to visit the Sports Office instead
 * and offers no upload.
 *
 * 21 Dec 2026: set as the shared formal notice (`Notice.tsx`), like the waiting page.
 */
export default function RejectedPage() {
  const { me } = useSession();
  if (!me) return null;
  const reason = me.rejection?.message.trim();
  const canSend = maySendPhotos(me);

  if (!canSend) {
    return (
      <NoticeSheet
        title="Please visit the Sports Office"
        lede="Your access to book courts has been stopped, and new photos can't be sent online this time. The Sports Office will resolve it with you in person."
      >
        {reason && <NoticeQuote label="Message from the Sports Office">{reason}</NoticeQuote>}
        <NoticeRows>
          <NoticeRow label="Where">{SPORTS_OFFICE_PLACE}</NoticeRow>
          <NoticeRow label="Bring">Your Ahmedabad University ID card</NoticeRow>
          <NoticeRow label="Email">
            <a className={NOTICE_LINK} href={`mailto:${SPORTS_OFFICE_EMAIL}`}>
              {SPORTS_OFFICE_EMAIL}
            </a>
          </NoticeRow>
        </NoticeRows>
      </NoticeSheet>
    );
  }

  return (
    <NoticeSheet
      title="Please send your ID photos again"
      lede="The Sports Office couldn't accept the photos you sent."
    >
      {reason && <NoticeQuote label="Reason given">{reason}</NoticeQuote>}
      <p className="mt-6 text-[0.9375rem] leading-relaxed text-charcoal">
        Before you retake them, fit all four corners in the frame, hold steady until the text is
        sharp, and avoid glare from lights or windows.
      </p>
      <ButtonLink to="/onboarding/photos" className="mt-6 w-full sm:w-auto">
        Send new photos
      </ButtonLink>
    </NoticeSheet>
  );
}
