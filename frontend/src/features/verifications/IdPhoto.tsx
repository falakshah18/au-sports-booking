import { IdCard, ImageOff, ZoomIn, ZoomOut } from 'lucide-react';
import { useState } from 'react';
import { Button, Segmented, Sheet } from '@/components/ui';
import { idCardImageUrl } from '@/lib/api/endpoints';
import type { IdCardSide } from '@/lib/api/types';
import { cn } from '@/lib/cn';

const SIDE_LABEL: Record<IdCardSide, string> = { front: 'Front', back: 'Back' };

function altText(side: IdCardSide, name: string) {
  return `${SIDE_LABEL[side]} of ${name}'s ID card`;
}

export interface IdPhotoProps {
  userId: string;
  name: string;
  side: IdCardSide;
  /** "Click to zoom" (desktop) / "Tap to zoom" (touch). */
  zoomHint: string;
  onZoom: () => void;
  caption?: boolean;
  className?: string;
}

/** One ID card photo streamed from the staff-only endpoint; the whole tile opens the zoom view. */
export function IdPhoto({
  userId,
  name,
  side,
  zoomHint,
  onZoom,
  caption = true,
  className,
}: IdPhotoProps) {
  const [failed, setFailed] = useState(false);
  return (
    <figure className={className}>
      <button
        type="button"
        onClick={onZoom}
        className="group relative flex aspect-[5/3] w-full items-center justify-center overflow-hidden rounded-xl border border-line bg-booked"
      >
        {failed ? (
          <span className="flex flex-col items-center gap-2 text-slate">
            <ImageOff aria-hidden="true" size={28} strokeWidth={2} />
            <span className="text-sm">{altText(side, name)} didn&apos;t load</span>
          </span>
        ) : (
          <img
            src={idCardImageUrl(userId, side)}
            alt={altText(side, name)}
            onError={() => setFailed(true)}
            className="h-full w-full object-contain"
          />
        )}
        <span className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-white px-3 py-1 text-sm font-semibold whitespace-nowrap text-ink shadow-sm group-hover:bg-offwhite">
          <ZoomIn aria-hidden="true" size={16} strokeWidth={2} />
          {zoomHint}
        </span>
      </button>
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
  /** Extra line under the title (programme · year). */
  detail?: string;
  initialSide: IdCardSide;
  onClose: () => void;
}

/** Big view of both sides with a 2× zoom (pinch-zoom also works on phones). */
export function IdZoomSheet({ userId, name, detail, initialSide, onClose }: IdZoomSheetProps) {
  const [side, setSide] = useState<IdCardSide>(initialSide);
  const [zoomed, setZoomed] = useState(false);
  const [failed, setFailed] = useState<IdCardSide[]>([]);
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
        <div className="max-h-[65dvh] overflow-auto rounded-xl border border-line bg-booked">
          {failed.includes(side) ? (
            <p className="flex flex-col items-center gap-2 px-4 py-16 text-center text-slate">
              <ImageOff aria-hidden="true" size={28} strokeWidth={2} />
              {altText(side, name)} didn&apos;t load. Try again in a moment.
            </p>
          ) : (
            <img
              key={side}
              src={idCardImageUrl(userId, side)}
              alt={altText(side, name)}
              onError={() => setFailed((current) => [...current, side])}
              className={cn('block h-auto max-w-none', zoomed ? 'w-[200%]' : 'w-full')}
            />
          )}
        </div>
      </div>
    </Sheet>
  );
}

/** Small decorative thumbnail of the card front (bulk approve rows); an icon if it can't load. */
export function IdThumb({ userId }: { userId: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-booked text-slate">
      {failed ? (
        <IdCard aria-hidden="true" size={22} strokeWidth={2} />
      ) : (
        <img
          src={idCardImageUrl(userId, 'front')}
          alt=""
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      )}
    </span>
  );
}
