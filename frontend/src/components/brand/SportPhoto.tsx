import { cn } from '@/lib/cn';
import { sportMeta } from './sportMeta';

export interface SportPhotoProps {
  sportName: string;
  /** Zoom in on where the play is (tiles and thumbnails); banners show the whole width. */
  zoomed?: boolean;
  width?: number;
  height?: number;
  loading?: 'lazy' | 'eager';
  className?: string;
}

/**
 * AU's photo of a sport, cropped around where the play is (`focus` in sportMeta) and given the
 * same light grade, so photos taken on different days sit together. Decorative (`alt=""`): the
 * sport's name is always written next to it. Renders nothing for a sport without a photo. The
 * parent sets the size and clips it (`overflow-hidden`).
 */
export function SportPhoto({
  sportName,
  zoomed = false,
  width,
  height,
  loading = 'lazy',
  className,
}: SportPhotoProps) {
  const { photo, focus, zoom } = sportMeta(sportName);
  if (!photo) return null;
  return (
    <img
      src={photo}
      alt=""
      width={width}
      height={height}
      loading={loading}
      decoding="async"
      className={cn('block size-full object-cover saturate-[.94] contrast-[1.04]', className)}
      style={{
        objectPosition: focus,
        ...(zoomed && zoom !== 1 ? { transform: `scale(${zoom})`, transformOrigin: focus } : {}),
      }}
    />
  );
}
