import { Clock, MessageCircle, Send, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useNavigate } from 'react-router';
import { homePathFor, studentStage } from '@/auth/stage';
import { useSession } from '@/auth/useSession';
import { BackLink } from '@/components/BackLink';
import { Banner, Button, Checkbox, PageHeader } from '@/components/ui';
import type { IdCardSide, Me } from '@/lib/api/types';
import { ActionBar } from './ActionBar';
import {
  clearOnboardingDraft,
  loadPhotoDraft,
  restorePhotoDraft,
  savePhotoDraft,
  type PhotoSet,
} from './draft';
import { IdPhotoTile } from './IdPhotoTile';
import { PhotoTipsRow } from './PhotoTips';
import { PhotoError, prepareIdPhoto, UNREADABLE_MESSAGE } from './imagePipeline';
import { useSubmitOnboarding } from './queries';
import { mapSubmitError } from './submitErrors';

const SIDES: readonly IdCardSide[] = ['front', 'back'];

/** components.md `<ConsentCheckbox>` — exact wording. */
export const CONSENT_TEXT =
  'I agree that the Sports Office may keep these photos to verify that I am a current member of Ahmedabad University. They are never shown to other students.';

/**
 * Retention in plain words (business-rules.md Rule 5, ADR-011, decisions A2/G28/G29): 6 months
 * after access ends, or after the last upload or rejection if the ID is never approved.
 */
export const RETENTION_TEXT =
  'The photos are used only for this check. They are kept until 6 months after your access ends (or after your last upload or rejection, if your ID is never approved), or until you ask the Sports Office to delete them.';

/** S03 — ID card photos: front and back of the AU ID card plus the storage consent. */
export default function PhotosPage() {
  const { me } = useSession();
  if (!me) return null;
  return <PhotosForm me={me} />;
}

type SideFlags = Record<IdCardSide, boolean>;
type SideErrors = Partial<Record<IdCardSide, string>>;

function PhotosForm({ me }: { me: Me }) {
  const navigate = useNavigate();
  const submit = useSubmitOnboarding();
  const [photos, setPhotos] = useState<PhotoSet>(() => loadPhotoDraft(me.id));
  const [processing, setProcessing] = useState<SideFlags>({ front: false, back: false });
  const [photoErrors, setPhotoErrors] = useState<SideErrors>({});
  const [consent, setConsent] = useState(false);
  const [consentError, setConsentError] = useState<string>();
  const tileRefs = {
    front: useRef<HTMLButtonElement>(null),
    back: useRef<HTMLButtonElement>(null),
  };
  const consentRef = useRef<HTMLInputElement>(null);
  const submitErrorRef = useRef<HTMLDivElement>(null);
  /** Latest pick per side, so a slow earlier pick can't overwrite a newer one. */
  const picks = useRef<Record<IdCardSide, number>>({ front: 0, back: 0 });
  /** One photo at a time (memory on low-end phones): picks wait for the one before. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  /**
   * Set from the first tap until the request settles: `submit.isPending` (and the disabled
   * button) only arrive with the next render, too late for a quick second tap.
   */
  const sending = useRef(false);

  // After a reload (or a tab the browser discarded while the camera was open), bring back the
  // photos already picked on this device. A pick made meanwhile wins.
  useEffect(() => {
    let active = true;
    void restorePhotoDraft(me.id).then((restored) => {
      if (!active || !(restored.front ?? restored.back)) return;
      setPhotos((current) => ({ ...restored, ...current }));
    });
    return () => {
      active = false;
    };
  }, [me.id]);

  function handleFile(side: IdCardSide, file: File) {
    const pick = ++picks.current[side];
    const isLatest = () => picks.current[side] === pick;
    setProcessing((current) => ({ ...current, [side]: true }));
    setPhotoErrors((current) => ({ ...current, [side]: undefined }));
    queue.current = queue.current.then(async () => {
      try {
        if (!isLatest()) return;
        const prepared = await prepareIdPhoto(file);
        if (!isLatest()) return;
        const next: PhotoSet = { ...loadPhotoDraft(me.id), [side]: prepared };
        savePhotoDraft(me.id, next);
        setPhotos(next);
        // Drops a "still getting ready" message from a Send tapped meanwhile.
        setPhotoErrors((current) => ({ ...current, [side]: undefined }));
      } catch (error) {
        if (!isLatest()) return;
        setPhotoErrors((current) => ({
          ...current,
          [side]: error instanceof PhotoError ? error.message : UNREADABLE_MESSAGE,
        }));
      } finally {
        if (isLatest()) setProcessing((current) => ({ ...current, [side]: false }));
      }
    });
  }

  function handleSubmit() {
    if (sending.current) return;
    const missing: SideErrors = {};
    for (const side of SIDES) {
      // A retake that failed must not send the photo it was replacing: the tile shows the error.
      if (photoErrors[side]) {
        missing[side] = 'This photo needs to be added again: the last one was not readable.';
        continue;
      }
      // A retake still getting ready must not send the photo it replaces.
      if (photos[side] && !processing[side]) continue;
      missing[side] = processing[side]
        ? 'This photo is still getting ready. Wait a moment, then try again.'
        : `Add a photo of the ${side} of your ID card.`;
    }
    const needsConsent = !consent;
    if (missing.front || missing.back || needsConsent) {
      flushSync(() => {
        setPhotoErrors((current) => ({ ...current, ...missing }));
        setConsentError(
          needsConsent ? 'Tick the box to agree before you send your photos.' : undefined,
        );
      });
      const target = missing.front
        ? tileRefs.front.current
        : missing.back
          ? tileRefs.back.current
          : consentRef.current;
      target?.focus();
      revealError(target);
      return;
    }

    sending.current = true;
    submit.mutate(
      {
        consent: true,
        front_image: photos.front!,
        back_image: photos.back!,
      },
      {
        onSuccess: () => {
          clearOnboardingDraft();
          void navigate('/pending', { replace: true });
        },
        onError: (error) => {
          const failure = mapSubmitError(error);
          if (failure.kind === 'photos') {
            setPhotoErrors((current) => ({
              ...current,
              ...Object.fromEntries(failure.sides.map((side) => [side, failure.message])),
            }));
            requestAnimationFrame(() => {
              const tile = tileRefs[failure.sides[0]].current;
              tile?.focus();
              revealError(tile);
            });
          } else {
            requestAnimationFrame(() => submitErrorRef.current?.focus());
          }
        },
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  }

  /**
   * Scroll the error line of the control just focused into view, clear of the sticky header and
   * the fixed "Send for approval" bar (ActionBar sets the scroll padding). Focusing alone kept the
   * page still when the control was visible but its error sat under the bar (raters, 22 Dec 2026).
   */
  function revealError(control: HTMLElement | null) {
    if (!control) return;
    const ids = control.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
    const error = ids
      .map((id) => document.getElementById(id))
      .find((element) => element?.textContent?.trim() && element.id.includes('error'));
    const smooth =
      typeof window.matchMedia === 'function' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    (error ?? control).scrollIntoView?.({
      block: 'nearest',
      behavior: smooth ? 'smooth' : 'auto',
    });
  }

  const rejectionReason =
    me.verification_status === 'REVOKED' && me.rejection?.message.trim()
      ? me.rejection.message
      : null;

  // A student who opened this from their status page ("Change my photos", "Send new photos",
  // "Renew") may go back without sending anything; for a new student it is the first step.
  const canLeave = studentStage(me) !== 'needs_onboarding';

  return (
    <div>
      {canLeave && <BackLink fallback={homePathFor(me)} className="mb-3" />}
      <PageHeader
        title="Your Ahmedabad University ID card"
        subtitle="Photograph both sides of your ID card. The Sports Office checks them once to confirm you are a current student or employee."
      />

      {rejectionReason && (
        <div className="mb-4 flex gap-3 rounded-xl border border-amber-line bg-amber-tint p-4 text-ink">
          <MessageCircle
            aria-hidden="true"
            size={22}
            strokeWidth={2}
            className="mt-0.5 shrink-0 text-amber"
          />
          <p className="min-w-0 text-[0.9375rem] [overflow-wrap:anywhere]">
            <span className="font-semibold text-amber">Sports Office said: </span>
            <span dir="auto">&ldquo;{rejectionReason}&rdquo;</span>
          </p>
        </div>
      )}

      <PhotoTipsRow />

      <div className="mx-auto mt-5 grid max-w-[26rem] grid-cols-2 gap-4 sm:gap-6">
        {SIDES.map((side) => (
          <IdPhotoTile
            key={side}
            side={side}
            photo={photos[side]}
            processing={processing[side]}
            error={photoErrors[side]}
            buttonRef={tileRefs[side]}
            onSelectFile={(file) => handleFile(side, file)}
          />
        ))}
      </div>

      <Checkbox
        ref={consentRef}
        className="mt-6"
        label={CONSENT_TEXT}
        aria-describedby="consent-retention"
        checked={consent}
        error={consentError}
        onChange={(event) => {
          setConsent(event.target.checked);
          if (event.target.checked) setConsentError(undefined);
        }}
      />
      <p id="consent-retention" className="pl-8 text-[0.9375rem] text-slate">
        {RETENTION_TEXT}
      </p>
      <p className="pl-8 text-[0.9375rem]">
        {/* New tab, so the chosen photos aren't lost. */}
        <a
          href="/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-au-red underline"
        >
          <ShieldCheck aria-hidden="true" size={18} strokeWidth={2} className="shrink-0" />
          How we use your data<span className="sr-only"> (opens in a new tab)</span>
        </a>
      </p>

      <p className="mt-4 border-t border-line pt-4 text-[0.9375rem] text-slate">
        Sending your photos also confirms that you accept the{' '}
        <a
          href="/terms"
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-au-red underline underline-offset-2"
        >
          terms and conditions
        </a>
        , as you do each time you renew.
      </p>

      {submit.isError && mapSubmitError(submit.error).kind !== 'photos' && (
        <div ref={submitErrorRef} tabIndex={-1} className="mt-5 rounded-xl">
          <Banner
            tone="danger"
            title="Your photos weren't sent"
            text={mapSubmitError(submit.error).message}
          />
        </div>
      )}

      <ActionBar
        note={
          <>
            <Clock aria-hidden="true" size={18} strokeWidth={2} className="shrink-0" />
            Usually approved within a few days
          </>
        }
      >
        <Button fullWidth leadingIcon={Send} loading={submit.isPending} onClick={handleSubmit}>
          {submit.isPending ? 'Sending…' : 'Send for approval'}
        </Button>
      </ActionBar>
    </div>
  );
}
