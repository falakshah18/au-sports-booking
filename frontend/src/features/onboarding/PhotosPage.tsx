import { useQueryClient } from '@tanstack/react-query';
import { Info, MessageCircle, Send } from 'lucide-react';
import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, Navigate, useNavigate } from 'react-router';
import { useSession } from '@/auth/useSession';
import { Banner, Button, Checkbox, PageHeader } from '@/components/ui';
import { queryKeys } from '@/lib/api/queryKeys';
import type { IdCardSide, Me } from '@/lib/api/types';
import { ActionBar } from './ActionBar';
import {
  clearOnboardingDraft,
  completeDetails,
  loadPhotoDraft,
  savePhotoDraft,
  type OnboardingDetails,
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
  'I agree that AU sports staff can keep these photos to confirm who I am. They are never shown to other students.';

/**
 * The terms checkbox (#150, decision G27): its own tick, separate from the photo consent above,
 * for the versioned terms on /terms. Asked when `me.terms.must_accept`: at first registration, at
 * every renewal (the re-verify flow runs through this step) and after the terms changed; not again
 * for a rejected registration or renewal sent again.
 */
export const TERMS_TEXT = 'I have read and agree to the terms and conditions.';
export const TERMS_ALREADY_TEXT = "You've already agreed to the current terms and conditions.";
const TERMS_LINK_TEXT = 'Read the terms and conditions';

/**
 * Retention in plain words (business-rules.md Rule 5, ADR-011, decisions A2/G28/G29): 6 months
 * after access ends, or after the last upload or rejection if the ID is never approved.
 */
export const RETENTION_TEXT =
  'We keep the photos so staff can re-check your ID, until 6 months after your access ends (or after your last upload or rejection, if your ID is never approved) or until you ask the sports office to delete them.';

/** Decision H5: the consent covers students under 18 explicitly; the notice says what applies. */
export const UNDER_18_TEXT =
  'Students under 18: please read what this means for you before you agree.';

/** S03 — ID card photos (step 2 of 2). Needs step 1 (draft or the details the server has). */
export default function PhotosPage() {
  const { me } = useSession();
  if (!me) return null;
  const details = completeDetails(me);
  if (!details) return <Navigate to="/onboarding/details" replace />;
  return <PhotosForm me={me} details={details} />;
}

type SideFlags = Record<IdCardSide, boolean>;
type SideErrors = Partial<Record<IdCardSide, string>>;

function PhotosForm({ me, details }: { me: Me; details: OnboardingDetails }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const submit = useSubmitOnboarding();
  // Staff never get here; `terms` is null only for them.
  const mustAcceptTerms = me.terms?.must_accept ?? false;
  const [photos, setPhotos] = useState<PhotoSet>(() => loadPhotoDraft(me.id));
  const [processing, setProcessing] = useState<SideFlags>({ front: false, back: false });
  const [photoErrors, setPhotoErrors] = useState<SideErrors>({});
  const [consent, setConsent] = useState(false);
  const [consentError, setConsentError] = useState<string>();
  const [terms, setTerms] = useState(false);
  const [termsError, setTermsError] = useState<string>();
  const tileRefs = {
    front: useRef<HTMLButtonElement>(null),
    back: useRef<HTMLButtonElement>(null),
  };
  const consentRef = useRef<HTMLInputElement>(null);
  const termsRef = useRef<HTMLInputElement>(null);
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
      // A retake still getting ready must not send the photo it replaces.
      if (photos[side] && !processing[side]) continue;
      missing[side] = processing[side]
        ? 'This photo is still getting ready. Wait a moment, then try again.'
        : `Add a photo of the ${side} of your ID card.`;
    }
    const needsConsent = !consent;
    const needsTerms = mustAcceptTerms && !terms;
    if (missing.front || missing.back || needsConsent || needsTerms) {
      flushSync(() => {
        setPhotoErrors((current) => ({ ...current, ...missing }));
        setConsentError(
          needsConsent ? 'Tick the box to agree before you send your photos.' : undefined,
        );
        setTermsError(
          needsTerms ? 'Tick the box to accept the terms before you send your photos.' : undefined,
        );
      });
      if (missing.front) tileRefs.front.current?.focus();
      else if (missing.back) tileRefs.back.current?.focus();
      else if (needsConsent) consentRef.current?.focus();
      else termsRef.current?.focus();
      return;
    }

    sending.current = true;
    submit.mutate(
      {
        program_id: details.program_id,
        admission_year: details.admission_year,
        graduation_year: details.graduation_year,
        consent: true,
        terms_version: mustAcceptTerms ? (me.terms?.current_version ?? null) : null,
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
          if (failure.kind === 'details') {
            void navigate('/onboarding/details', { state: { notice: failure.message } });
          } else if (failure.kind === 'terms') {
            // The version changed (or a tick became due): re-read `me`, tick again.
            setTerms(false);
            setTermsError(failure.message);
            void queryClient.invalidateQueries({ queryKey: queryKeys.me });
            requestAnimationFrame(() => termsRef.current?.focus());
          } else if (failure.kind === 'photos') {
            setPhotoErrors((current) => ({
              ...current,
              ...Object.fromEntries(failure.sides.map((side) => [side, failure.message])),
            }));
            requestAnimationFrame(() => tileRefs[failure.sides[0]].current?.focus());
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

  const rejectionReason =
    me.verification_status === 'REVOKED' && me.rejection?.message.trim()
      ? me.rejection.message
      : null;

  return (
    <div>
      <PageHeader title="Photograph your AU ID card" />

      {rejectionReason && (
        <div className="mb-4 flex gap-3 rounded-xl border border-amber-line bg-amber-tint p-4 text-ink">
          <MessageCircle
            aria-hidden="true"
            size={22}
            strokeWidth={2}
            className="mt-0.5 shrink-0 text-amber"
          />
          <p className="text-[0.9375rem]">
            <span className="font-semibold text-amber">Sports office said: </span>
            &ldquo;{rejectionReason}&rdquo;
          </p>
        </div>
      )}

      <PhotoTipsRow />

      <div className="mt-5 flex flex-col gap-5">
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
        className="mt-5"
        label={CONSENT_TEXT}
        aria-describedby="consent-retention consent-under-18"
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
      <p className="pl-8 text-[0.9375rem] text-slate">
        <span id="consent-under-18">{UNDER_18_TEXT}</span>{' '}
        {/* New tab, so the chosen photos aren't lost. */}
        <a
          href="/privacy#under-18"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center font-semibold text-au-red underline"
        >
          If you are under 18 (opens in a new tab)
        </a>
      </p>
      <p className="pl-8 text-[0.9375rem]">
        <a
          href="/privacy"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center font-semibold text-au-red underline"
        >
          How we use your data (opens in a new tab)
        </a>
      </p>

      {mustAcceptTerms ? (
        <>
          <Checkbox
            ref={termsRef}
            className="mt-5"
            label={TERMS_TEXT}
            aria-describedby="terms-link"
            checked={terms}
            error={termsError}
            onChange={(event) => {
              setTerms(event.target.checked);
              if (event.target.checked) setTermsError(undefined);
            }}
          />
          <p id="terms-link" className="pl-8 text-[0.9375rem] text-slate">
            <Link
              to="/terms"
              className="inline-flex min-h-11 items-center font-semibold text-au-red underline"
            >
              {TERMS_LINK_TEXT}
            </Link>
          </p>
        </>
      ) : (
        <p className="mt-5 text-[0.9375rem] text-slate">
          {termsError && <span className="block font-semibold text-danger">{termsError}</span>}
          {TERMS_ALREADY_TEXT}{' '}
          <Link
            to="/terms"
            className="inline-flex min-h-11 items-center font-semibold text-au-red underline"
          >
            {TERMS_LINK_TEXT}
          </Link>
        </p>
      )}

      {submit.isError && !['photos', 'terms'].includes(mapSubmitError(submit.error).kind) && (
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
            <Info aria-hidden="true" size={18} strokeWidth={2} className="shrink-0" />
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
