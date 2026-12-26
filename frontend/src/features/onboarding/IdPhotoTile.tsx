import { Camera, CircleAlert, CircleCheck, IdCard, RotateCw } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { Spinner } from '@/components/ui';
import type { IdCardSide } from '@/lib/api/types';
import { cn } from '@/lib/cn';

/** What the file picker offers. No `capture`, so phones offer the camera and the gallery. */
export const PHOTO_ACCEPT = 'image/*,.heic,.heif';

export interface IdPhotoTileProps {
  side: IdCardSide;
  /** The prepared file; the tile makes (and revokes) its own thumbnail URL. */
  photo: Blob | undefined;
  /** The picked file is being converted/compressed. */
  processing: boolean;
  /** Plain-English problem with this side (missing on submit, unreadable file, …). */
  error?: string;
  onSelectFile: (file: File) => void;
  /** The tile's main button (focused when this side has a problem). */
  buttonRef?: Ref<HTMLButtonElement>;
}

/**
 * Front / back ID photo tile (components.md `<IdPhotoTile>`): empty → processing → done, with an
 * error state. No `capture` attribute, so phones offer both the camera and the gallery.
 *
 * 21 Dec 2026: the tile is shaped like the Ahmedabad University ID card, which is portrait
 * (CR80, 54 × 85.6 mm, rounded corners), so the two sides sit side by side. While empty it shows a
 * faint outline of that side (front: red band, photo and name lines; back: red card with the
 * barcode label), so students can tell which side goes where.
 */
export function IdPhotoTile({
  side,
  photo,
  processing,
  error,
  onSelectFile,
  buttonRef,
}: IdPhotoTileProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  // `-error` in the id lets the page find this line to scroll it into view (PhotosPage).
  const errorId = `${useId()}-error`;
  const sideWord = side === 'front' ? 'front' : 'back';
  const SideWord = side === 'front' ? 'Front' : 'Back';
  /** The tile; its one button (Add or Retake) is found inside it to give focus back. */
  const tileRef = useRef<HTMLDivElement>(null);
  /**
   * A file was just picked from this tile: keep focus here through the swap of buttons. Set when
   * the file arrives, not when the picker opens (review of #354): a picker closed without a file
   * then leaves nothing behind, in every browser, and no later change pulls focus to the tile.
   */
  const keepFocus = useRef(false);
  const openPicker = () => inputRef.current?.click();

  // A cancelled picker (the `cancel` event: Chromium, Firefox, Safari 16.4+) also drops a flag
  // that is still set, e.g. from a pick that changed nothing on the page. React has no `onCancel`
  // for inputs, so it is listened to directly.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const onCancel = () => {
      keepFocus.current = false;
    };
    input.addEventListener('cancel', onCancel);
    return () => input.removeEventListener('cancel', onCancel);
  }, []);
  const [preview, setPreview] = useState<{ blob: Blob; url: string } | null>(null);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!photo || typeof URL.createObjectURL !== 'function') return;
    const url = URL.createObjectURL(photo);
    // Syncs React with an external resource (a blob URL) that must be revoked on cleanup.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreview({ blob: photo, url });
    return () => {
      URL.revokeObjectURL(url); // replaced or unmounted
    };
  }, [photo]);
  const previewUrl = preview && preview.blob === photo ? preview.url : null;

  // Picking a photo swaps "Add front" for a spinner, then for "Retake": the focused button goes
  // away and focus fell to <body> (raters, 22 Dec 2026). Put it on the tile's new button, unless
  // the student has moved on to something else meanwhile.
  useEffect(() => {
    if (!keepFocus.current || processing) return;
    keepFocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) {
      tileRef.current?.querySelector('button')?.focus();
    }
  }, [processing, photo, error]);

  const input = (
    <input
      ref={inputRef}
      type="file"
      accept={PHOTO_ACCEPT}
      tabIndex={-1}
      aria-label={`${SideWord} photo of your ID card`}
      className="hidden"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = ''; // picking the same file again still fires onChange
        keepFocus.current = Boolean(file);
        if (file) onSelectFile(file);
      }}
    />
  );

  // One live region that stays in the page, so each change is spoken ("Front photo added"); a
  // region inserted together with its text is not announced (WCAG 4.1.3).
  const statusText = processing
    ? `Getting your ${sideWord} photo ready…`
    : error
      ? `${SideWord} photo: ${error}`
      : photo
        ? `${SideWord} photo added.`
        : '';
  const status = (
    <p role="status" className="sr-only">
      {statusText}
    </p>
  );

  const errorLine = error && (
    <p
      id={errorId}
      className="mt-2 flex items-start gap-1.5 text-[0.875rem] leading-snug font-semibold text-danger"
    >
      <CircleAlert aria-hidden="true" size={16} strokeWidth={2} className="mt-0.5 shrink-0" />
      {error}
    </p>
  );

  /**
   * Both tiles' caption rows are 44px, so "Front" and "Back" line up in every state. They wrap: at
   * 200% text on a 320 px phone "Back" and "Barcode side" are wider than a half-width tile, and the
   * page scrolled sideways (QA 25 Dec 2026).
   */
  const captionRow = 'mt-2 flex min-h-11 flex-wrap items-center justify-between gap-x-2';
  const caption = (
    <p className={captionRow}>
      <span className="font-semibold text-ink">{SideWord}</span>
      <span className="text-[0.8125rem] text-slate">
        {side === 'front' ? 'Photo side' : 'Barcode side'}
      </span>
    </p>
  );

  /** The card-shaped frame every state shares: portrait, the AU card's proportions. */
  const frame = 'relative aspect-[54/85.6] w-full overflow-hidden rounded-[10px]';

  let body: ReactNode;
  if (processing) {
    body = (
      <>
        <div
          className={cn(
            frame,
            'flex flex-col items-center justify-center gap-3 border-2 border-line bg-white px-3 text-center text-charcoal',
          )}
        >
          <Spinner size={26} label={null} className="text-au-red" />
          <p aria-hidden="true" className="text-[0.9375rem] font-semibold">
            Getting your photo ready…
          </p>
        </div>
        {caption}
        {errorLine}
      </>
    );
  } else if (photo) {
    body = (
      <>
        <div className={cn(frame, 'border-2 bg-booked', error ? 'border-danger' : 'border-green')}>
          {previewUrl && brokenUrl !== previewUrl ? (
            <img
              onError={() => setBrokenUrl(previewUrl)}
              src={previewUrl}
              alt={`${SideWord} of your ID card, as you took it`}
              className="size-full object-cover"
            />
          ) : (
            <span className="flex size-full items-center justify-center text-slate">
              <IdCard aria-hidden="true" size={36} strokeWidth={2} />
            </span>
          )}
          {/* Not "Added" over a photo the server refused (raters, 22 Dec 2026). */}
          {!error && (
            <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-white/95 py-0.5 pr-2.5 pl-1.5 text-[0.8125rem] font-semibold text-green shadow-sm">
              <CircleCheck aria-hidden="true" size={16} strokeWidth={2.25} />
              Added
            </span>
          )}
        </div>
        <p className={captionRow}>
          <span className="font-semibold text-ink">{SideWord}</span>
          <button
            ref={buttonRef}
            type="button"
            onClick={openPicker}
            aria-describedby={error ? errorId : undefined}
            className="-mr-1 inline-flex min-h-11 items-center gap-1 rounded-lg px-1 font-semibold text-au-red hover:bg-au-red-tint"
          >
            <RotateCw aria-hidden="true" size={18} strokeWidth={2} />
            Retake<span className="sr-only"> the {sideWord} photo</span>
          </button>
        </p>
        {errorLine}
      </>
    );
  } else {
    body = (
      <>
        <button
          ref={buttonRef}
          type="button"
          onClick={openPicker}
          aria-describedby={error ? errorId : undefined}
          className={cn(
            frame,
            'group block border-2 border-dashed text-left transition-colors focus-visible:outline-offset-2',
            error
              ? 'border-danger bg-danger-tint'
              : 'border-au-red/45 bg-white hover:border-au-red hover:bg-au-red-tint',
          )}
        >
          <CardOutline side={side} />
          {/* The same place on both sides (raters, 22 Dec 2026: "Add front" sat about 100px lower
              than "Add back"), under the drawing. */}
          <span className="absolute inset-x-0 bottom-[6%] flex flex-col items-center gap-1.5 px-2 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-au-red text-white shadow-sm transition-transform group-hover:scale-105">
              <Camera aria-hidden="true" size={24} strokeWidth={2} />
            </span>
            <span className="text-[0.9375rem] leading-tight font-semibold text-au-red">
              {/* The spoken name starts with the visible words (WCAG 2.5.3). */}
              Add {sideWord} <span className="sr-only">side of your ID card</span>
            </span>
          </span>
        </button>
        {caption}
        {errorLine}
      </>
    );
  }

  return (
    <div ref={tileRef}>
      {input}
      {status}
      {body}
    </div>
  );
}

/**
 * A faint drawing of one side of the AU ID card, so the empty slot reads as "this side here".
 * Front: red header band, the photo, then name, school and ID lines. Back: an all-red card with
 * the round badge, text lines and the white barcode label under them (the lower part stays clear
 * for the camera button, at the same height on both sides). Decorative only.
 */
function CardOutline({ side }: { side: IdCardSide }) {
  if (side === 'front') {
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 54 85.6"
        preserveAspectRatio="none"
        className="absolute inset-0 size-full"
      >
        <rect x="0" y="0" width="54" height="16" className="fill-au-red/12" />
        <rect
          x="8"
          y="5.5"
          width="5"
          height="5"
          rx="0.4"
          className="fill-none stroke-au-red/30"
          strokeWidth="0.6"
        />
        <rect x="15.5" y="6" width="16" height="1.6" rx="0.8" className="fill-au-red/25" />
        <rect x="15.5" y="8.8" width="12" height="1.6" rx="0.8" className="fill-au-red/25" />
        <rect x="18" y="21" width="18" height="21" rx="1" className="fill-charcoal/8" />
        <rect x="14" y="46" width="26" height="1.8" rx="0.9" className="fill-charcoal/12" />
        <rect x="11" y="50.5" width="32" height="1.4" rx="0.7" className="fill-charcoal/8" />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 54 85.6"
      preserveAspectRatio="none"
      className="absolute inset-0 size-full"
    >
      <rect x="0" y="0" width="54" height="85.6" className="fill-au-red/8" />
      <circle cx="27" cy="13" r="5" className="fill-white/80" />
      <rect x="15" y="21" width="24" height="1.6" rx="0.8" className="fill-au-red/20" />
      <rect x="12" y="25" width="30" height="1.4" rx="0.7" className="fill-au-red/15" />
      <rect x="4" y="34" width="46" height="9" rx="0.6" className="fill-white/85" />
      {[6, 8, 9.5, 12, 14, 15.5, 18, 21, 23, 24.5, 27, 30, 32, 34.5, 37, 39, 41, 43.5, 46].map(
        (x) => (
          <rect key={x} x={x} y="35.5" width="0.9" height="5" className="fill-charcoal/20" />
        ),
      )}
    </svg>
  );
}
