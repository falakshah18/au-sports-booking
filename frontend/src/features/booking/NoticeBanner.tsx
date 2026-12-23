import { useCallback, useRef, type RefObject } from 'react';
import { Banner, ButtonLink } from '@/components/ui';
import type { Notice } from './bookingUtils';

export interface NoticeBannerProps {
  notice: Notice;
  /** Body text (may include a block reason looked up from the refreshed grid). */
  text?: string;
  onDismiss: () => void;
  /**
   * Where focus goes when Dismiss takes the notice away while focus was in it (or on <body>),
   * so it does not fall to <body> (review of #354): the page heading.
   */
  focusAfterDismiss?: RefObject<HTMLElement | null>;
}

/**
 * The banner above the grid (S08 "Sorry, that spot just went", deep-link explanations). Takes
 * focus when it appears so screen readers read it (render it with `key={notice.id}`). For
 * deep links the page scrolls to the highlighted slot instead, so focusing doesn't scroll.
 */
export function NoticeBanner({ notice, text, onDismiss, focusAfterDismiss }: NoticeBannerProps) {
  const preventScroll = notice.source === 'link';
  const box = useRef<HTMLDivElement | null>(null);
  const focusOnMount = useCallback(
    (element: HTMLDivElement | null) => {
      box.current = element;
      element?.focus({ preventScroll });
    },
    [preventScroll],
  );

  function dismiss() {
    const active = document.activeElement;
    const hadFocus = !active || active === document.body || Boolean(box.current?.contains(active));
    onDismiss();
    if (hadFocus) focusAfterDismiss?.current?.focus();
  }

  return (
    <div ref={focusOnMount} tabIndex={-1} className="mt-4 mb-1 rounded-au outline-none">
      <Banner
        tone={notice.tone}
        title={notice.title}
        text={text}
        onDismiss={dismiss}
        action={
          notice.myBookingsLink ? (
            <ButtonLink to="/my-bookings" size="sm" variant="secondary">
              See my bookings
            </ButtonLink>
          ) : undefined
        }
      />
    </div>
  );
}
