import { IdCard, ImageOff, RotateCw, ZoomIn, ZoomOut } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button, Segmented, Sheet } from '@/components/ui';
import type { IdCardSide } from '@/lib/api/types';
import { cn } from '@/lib/cn';
import { focusWasLost } from './focus';
import { PHOTO_ERROR_TEXT, photoSrc, type PhotoStatus } from './photos';

const SIDE_LABEL: Record<IdCardSide, string> = { front: 'Front', back: 'Back' };

function altText(side: IdCardSide, name: string) {
  return `${SIDE_LABEL[side]} of ${name}'s ID card`;
}

interface IdImageProps {
  userId: string;
  name: string;
  side: IdCardSide;
  /** The student's `id_card_uploaded_at`, where known: new photos get a new URL and element. */
  version?: string | null;
  imgClassName: string;
  /** Classes for the skeleton / error box (it must hold the image's place). */
  boxClassName?: string;
  /** Once loaded: is the photo wider than tall? */
  onShape?: (landscape: boolean) => void;
  /** The photo was drawn, failed, or is being tried again. */
  onStatus?: (status: PhotoStatus) => void;
}

/** One ID photo: skeleton while loading, "Photo couldn't load. Try again." with a retry button. */
function IdImage({
  userId,
  name,
  side,
  version,
  imgClassName,
  boxClassName,
  onShape,
  onStatus,
}: IdImageProps) {
  const [state, setState] = useState<{ attempt: number; status: PhotoStatus }>({
    attempt: 0,
    status: 'loading',
  });
  // "Try again" goes away as soon as it is pressed (review of #354, round 3): focus moves to the
  // photo it reloads, and back to "Try again" if that fails too; never once the user has moved on.
  const focusPhoto = useRef(false);
  const focusRetry = useRef(false);
  return (
    <>
      {state.status === 'failed' ? (
        <span
          role="alert"
          className={cn('flex flex-col items-center gap-2 px-4 text-slate', boxClassName)}
        >
          <ImageOff aria-hidden="true" size={28} strokeWidth={2} />
          <span className="text-sm">
            {state.attempt > 0 ? "The photo still couldn't load. Try again." : PHOTO_ERROR_TEXT}
          </span>
          <Button
            ref={(button) => {
              if (!button || !focusRetry.current) return;
              focusRetry.current = false;
              if (focusWasLost()) button.focus();
            }}
            variant="secondary"
            size="sm"
            leadingIcon={RotateCw}
            onClick={(event) => {
              event.stopPropagation();
              focusPhoto.current = true;
              setState((s) => ({ attempt: s.attempt + 1, status: 'loading' }));
              onStatus?.('loading');
            }}
          >
            Try again
          </Button>
        </span>
      ) : (
        <>
          {state.status === 'loading' && (
            <div
              aria-hidden="true"
              data-image-placeholder=""
              className="absolute inset-0 animate-pulse bg-line"
            />
          )}
          <img
            key={state.attempt}
            ref={(img) => {
              if (!img || !focusPhoto.current) return;
              focusPhoto.current = false;
              if (focusWasLost()) img.focus();
            }}
            // Focusable from code only, for the move above.
            tabIndex={state.attempt > 0 ? -1 : undefined}
            src={photoSrc(userId, side, state.attempt, version)}
            alt={altText(side, name)}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget;
              if (naturalWidth > 0 && naturalHeight > 0) onShape?.(naturalWidth > naturalHeight);
              setState((s) => ({ ...s, status: 'loaded' }));
              onStatus?.('loaded');
            }}
            onError={(event) => {
              focusRetry.current = event.currentTarget === document.activeElement;
              setState((s) => ({ ...s, status: 'failed' }));
              onStatus?.('failed');
            }}
            // Inset ring: the frames clip anything outside the photo (overflow hidden or auto), so
            // the global 2 px-outside ring was invisible after a retry focused it (round 4).
            className={cn(imgClassName, 'focus-visible:outline-offset-[-3px]')}
          />
        </>
      )}
    </>
  );
}

export interface IdPhotoProps {
  userId: string;
  name: string;
  side: IdCardSide;
  /** See `photoSrc`. */
  version?: string | null;
  /** The small button's word ("Zoom"); the side and the name follow it for screen readers. */
  zoomHint: string;
  onZoom: () => void;
  onStatus?: (status: PhotoStatus) => void;
  caption?: boolean;
  className?: string;
}

/**
 * One ID card photo streamed from the staff-only endpoint, in a frame the shape of the photo: the
 * portrait card (54 x 85.6 mm) until it loads, landscape when the photo is landscape (raters 22 Dec
 * 2026: a landscape shot left 60% of a portrait frame empty). A "Zoom" button opens the big view.
 */
export function IdPhoto({
  userId,
  name,
  side,
  version,
  zoomHint,
  onZoom,
  onStatus,
  caption = true,
  className,
}: IdPhotoProps) {
  const photoKey = `${userId}:${side}:${version ?? ''}`;
  // Keyed by the photo, so a panel reused for the next student (Today) starts portrait again.
  const [shape, setShape] = useState<{ key: string; landscape: boolean } | null>(null);
  const landscape = shape?.key === photoKey && shape.landscape;
  return (
    <figure className={className}>
      {/* The University card is portrait, as on the student's upload step; a landscape photo of it
          gets a landscape frame. */}
      <div
        className={cn(
          'group relative flex w-full items-center justify-center overflow-hidden rounded-[10px] border border-line bg-booked',
          landscape ? 'aspect-[85.6/54]' : 'aspect-[54/85.6]',
        )}
      >
        {/* Keyed by student, side and upload: a panel that stays open while staff move to the
            next booker (Today), or while a student sends new photos, must never show, or report as
            failed, the previous photo. */}
        <IdImage
          key={photoKey}
          userId={userId}
          name={name}
          side={side}
          version={version}
          imgClassName="h-full w-full object-contain"
          onShape={(isLandscape) => setShape({ key: photoKey, landscape: isLandscape })}
          onStatus={onStatus}
        />
        <button
          type="button"
          onClick={onZoom}
          className="absolute right-2 bottom-2 inline-flex min-h-11 items-center gap-1 rounded-au border border-line bg-white/95 px-2.5 text-[0.8125rem] font-semibold whitespace-nowrap text-ink hover:bg-white"
        >
          <ZoomIn aria-hidden="true" size={15} strokeWidth={2} />
          {zoomHint}
          <span className="sr-only">: {altText(side, name)}</span>
        </button>
      </div>
      {caption && (
        <figcaption className="mt-2 text-sm font-semibold text-charcoal">
          {SIDE_LABEL[side]} of ID card
        </figcaption>
      )}
    </figure>
  );
}

export interface IdZoomSheetProps {
  userId: string;
  name: string;
  /** See `photoSrc`. */
  version?: string | null;
  /** Extra line under the title (for example the email). */
  detail?: string;
  initialSide: IdCardSide;
  onClose: () => void;
  onStatus?: (side: IdCardSide, status: PhotoStatus) => void;
}

/** Big view of both sides with a 2× zoom (pinch-zoom also works on phones). */
export function IdZoomSheet({
  userId,
  name,
  version,
  detail,
  initialSide,
  onClose,
  onStatus,
}: IdZoomSheetProps) {
  const [side, setSide] = useState<IdCardSide>(initialSide);
  const [zoomed, setZoomed] = useState(false);
  return (
    <Sheet open onClose={onClose} size="lg" title={`${name}'s ID card`} description={detail}>
      <div className="flex flex-col gap-3 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented
            options={[
              { value: 'front', label: 'Front' },
              { value: 'back', label: 'Back' },
            ]}
            value={side}
            onChange={setSide}
            label="Which side"
          />
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={zoomed ? ZoomOut : ZoomIn}
            onClick={() => setZoomed((z) => !z)}
          >
            {zoomed ? 'Fit to screen' : 'Zoom in'}
          </Button>
        </div>
        {/* The photo is centred in its box (it sat at the top, with the gap below). Auto margins,
            not align-items: center, which pushed a portrait photo taller than the box above its
            top edge, where it can't be scrolled to; auto margins centre only what fits. */}
        <div
          className={cn(
            'relative max-h-[65dvh] min-h-48 overflow-auto rounded-au border border-line bg-booked',
            !zoomed && 'flex',
          )}
        >
          <IdImage
            key={`${userId}:${side}:${version ?? ''}`}
            userId={userId}
            name={name}
            side={side}
            version={version}
            boxClassName={cn('py-16', !zoomed && 'm-auto')}
            imgClassName={cn('block h-auto max-w-none', zoomed ? 'w-[200%]' : 'm-auto w-full')}
            onStatus={(status) => onStatus?.(side, status)}
          />
        </div>
      </div>
    </Sheet>
  );
}

/** Small decorative thumbnail of the card front (bulk approve rows); an icon if it can't load. */
export function IdThumb({
  userId,
  version,
  onStatus,
}: {
  userId: string;
  version?: string | null;
  onStatus?: (status: PhotoStatus) => void;
}) {
  const src = photoSrc(userId, 'front', 0, version);
  // Which URL failed: new photos are tried afresh.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;
  return (
    <span className="flex h-14 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[4px] border border-line bg-booked text-slate">
      {failed ? (
        <IdCard aria-hidden="true" size={22} strokeWidth={2} />
      ) : (
        <img
          key={src}
          src={src}
          alt=""
          onLoad={() => onStatus?.('loaded')}
          onError={() => {
            setFailedSrc(src);
            onStatus?.('failed');
          }}
          // contain: a landscape photo shows whole, not as an unreadable cropped strip.
          className="h-full w-full object-contain"
        />
      )}
    </span>
  );
}
