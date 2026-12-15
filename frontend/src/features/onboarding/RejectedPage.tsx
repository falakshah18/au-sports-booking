import { Camera, IdCard, MessageCircle, Building2 } from 'lucide-react';
import { maySendPhotos } from '@/auth/stage';
import { useSession } from '@/auth/useSession';
import { ButtonLink } from '@/components/ui';
import { ActionBar } from './ActionBar';
import { PhotoTipsList } from './PhotoTips';
import { StatusHero } from './StatusHero';

/**
 * S11 — Photos not accepted: quotes the staff reason, fix tips, one button back to the photos
 * step (programme and year are kept from the earlier submission). When staff rejected the ID or
 * stopped access without allowing new photos (`rejection.allow_reupload` false, decision H16),
 * the page asks the student to visit the sports office instead and offers no upload.
 */
export default function RejectedPage() {
  const { me } = useSession();
  if (!me) return null;
  const reason = me.rejection?.message.trim();
  const canSend = maySendPhotos(me);

  return (
    <div>
      {canSend ? (
        <StatusHero icon={IdCard} tone="amber" title="Please send your ID photos again" />
      ) : (
        <StatusHero icon={Building2} tone="amber" title="Please visit the sports office">
          You can&apos;t send new photos yourself this time. Bring your AU ID card to the sports
          office and they will sort it out with you.
        </StatusHero>
      )}

      <section
        aria-labelledby="staff-message-title"
        className="mt-6 rounded-xl border border-amber-line bg-amber-tint p-5 text-ink"
      >
        <h2
          id="staff-message-title"
          className="flex items-center gap-2 text-lg font-bold text-amber"
        >
          <MessageCircle aria-hidden="true" size={22} strokeWidth={2} className="shrink-0" />
          Message from the sports office
        </h2>
        {reason ? (
          <blockquote className="mt-2 text-[1.0625rem]">&ldquo;{reason}&rdquo;</blockquote>
        ) : (
          <p className="mt-2 text-[1.0625rem]">
            {canSend
              ? "We couldn't accept your ID card photos. Please take them again."
              : 'Your access to book courts was stopped.'}
          </p>
        )}
      </section>

      {canSend && (
        <>
          <div className="mt-5">
            <PhotoTipsList />
          </div>

          <ActionBar>
            <ButtonLink to="/onboarding/photos" fullWidth leadingIcon={Camera}>
              Send new photos
            </ButtonLink>
          </ActionBar>
        </>
      )}
    </div>
  );
}
