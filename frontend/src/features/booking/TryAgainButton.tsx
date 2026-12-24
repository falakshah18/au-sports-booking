import { useLayoutEffect, useRef, type RefObject } from 'react';
import { Button } from '@/components/ui';
import type { TryAgain } from './useTryAgain';

/**
 * "Try again" on a notice that goes once the request works (useTryAgain). If the notice goes
 * while this button has focus (it worked by itself: a poll, the network back, a refocus; or the
 * page moved on), focus goes to `fallback`, the page heading, never to <body> (review of #354).
 */
export function TryAgainButton({
  retry,
  fallback,
}: {
  retry: TryAgain;
  fallback: RefObject<HTMLElement | null>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = button.current;
    const heading = fallback.current;
    // Runs as the notice is taken away, before its nodes leave the page: focus is still here.
    return () => {
      if (element && document.activeElement === element) heading?.focus();
    };
  }, [fallback]);
  return (
    <Button
      ref={button}
      data-try-again=""
      size="sm"
      variant="secondary"
      loading={retry.trying}
      onClick={retry.tryAgain}
    >
      Try again
    </Button>
  );
}
