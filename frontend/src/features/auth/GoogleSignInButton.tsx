import { GoogleLogin, GoogleOAuthProvider } from '@react-oauth/google';
import { RotateCw } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AU_EMAIL_DOMAIN } from '@/lib/constants';
import { cspNonce } from '@/lib/cspNonce';
import { GOOGLE_LOCALE } from './googleLocale';

/** Google draws its button at most 400px wide. */
export const GOOGLE_MAX_WIDTH = 400;

/** Google's "large" button is 40px tall. Its personalized "Continue as <name>" button is taller. */
export const GOOGLE_BUTTON_HEIGHT = 40;

/** Google's iframe adds a 2px margin above and below the button. */
const GOOGLE_BUTTON_MARGIN = 2;

/** How long to wait for Google's script to draw its button before saying it couldn't load. */
export const GOOGLE_LOAD_TIMEOUT_MS = 8000;

/**
 * A resize or rotation must be still this long before Google's button is drawn again at the new
 * width: each redraw is a new iframe from Google, so not one per frame of a window drag.
 */
export const GOOGLE_RESIZE_SETTLE_MS = 200;

export interface GoogleSignInButtonProps {
  clientId: string;
  disabled?: boolean;
  onCredential: (credential: string) => void;
  /** Google's own `onError` (popup closed, FedCM refused, …). */
  onError: () => void;
  /** The button never appeared: the script was blocked, failed (offline) or is too slow. */
  onLoadTimeout: () => void;
  /**
   * The load problem no longer stands: Google's button appeared after all (a slow network), or
   * the person pressed Try again. Only called after `onLoadTimeout`.
   */
  onRecovered?: () => void;
}

/** Google's container width for a box this wide (whole pixels, at most 400); 0 means unknown. */
function buttonWidth(box: HTMLElement | null): number | undefined {
  const measured = Math.floor(box?.clientWidth ?? 0);
  return measured > 0 ? Math.min(GOOGLE_MAX_WIDTH, measured) : undefined;
}

/**
 * Google's rendered "Continue with Google" button. The provider (and so Google's script,
 * accounts.google.com/gsi/client) is mounted here only, i.e. only on /login. A custom button
 * through `useGoogleLogin` would give an OAuth access token, not the ID token the API verifies.
 *
 * Layout (raters, 22 Dec 2026): the button starts at the text column's left edge and is as wide
 * as the column (Google caps it at 400px, and so does the column); it is drawn again at the new
 * width once a resize or rotation settles. While Google loads, "Loading Google sign-in…" holds the
 * 52px row, and only one button ever shows (Google briefly stacks its fallback above its iframe).
 * If the script fails, or nothing is drawn after 8 s, the page says so and a Try again button asks
 * for the script again; the notice clears itself if the button turns up after all.
 *
 * The box fits the height Google actually draws. It was a fixed 44px (Google's 40px button plus
 * its iframe's 2px margins), which cut the bottom off Google's personalized "Continue as <name>"
 * button — the one a signed-in Google account gets (F-11, 30 Dec 2026: a narrow, taller button with
 * its rounded bottom edge missing).
 */
export default function GoogleSignInButton({
  clientId,
  disabled,
  onCredential,
  onError,
  onLoadTimeout,
  onRecovered,
}: GoogleSignInButtonProps) {
  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const tryAgain = useRef<HTMLButtonElement>(null);
  // Google's button is a fixed-width iframe: ask for the column's width (up to Google's 400px) so
  // it lines up with the text above it. jsdom has no layout (0), so tests get Google's default.
  const [width, setWidth] = useState<number | undefined>(undefined);
  // Google's button is mounted only once the first width is known, so it is drawn once, not
  // first at Google's default width and again at the column's.
  const [measured, setMeasured] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [drawn, setDrawn] = useState(false);
  const [failed, setFailed] = useState(false);
  // What Google drew, in px: 40 for its "large" button, more for the personalized one.
  const [buttonHeight, setButtonHeight] = useState(GOOGLE_BUTTON_HEIGHT);

  const measureButton = useCallback((element: HTMLElement) => {
    const height = Math.ceil(element.getBoundingClientRect().height);
    // 0 in jsdom, and before layout in a browser: keep Google's own 40px until it is drawn.
    if (height > 0) setButtonHeight((current) => (current === height ? current : height));
  }, []);

  useLayoutEffect(() => {
    const element = box.current;
    setWidth(buttonWidth(element));
    setMeasured(true);
    if (!element || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      // Same whole-pixel width: React skips the update and Google's button stays as it is.
      timer = setTimeout(() => setWidth(buttonWidth(element)), GOOGLE_RESIZE_SETTLE_MS);
    });
    observer.observe(element);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  const callbacks = useRef({ onLoadTimeout, onRecovered });
  useEffect(() => {
    callbacks.current = { onLoadTimeout, onRecovered };
  });
  const failedRef = useRef(false);
  const drawnRef = useRef(false);

  /**
   * Try again is about to go (pressed, or Google's button turned up): if it has focus, focus
   * moves to the sign-in row first, so it never falls to <body> (review of #354, WCAG 2.4.3).
   */
  const keepFocus = useCallback(() => {
    if (tryAgain.current && tryAgain.current === document.activeElement) row.current?.focus();
  }, []);

  const fail = useCallback(() => {
    if (failedRef.current || drawnRef.current) return;
    failedRef.current = true;
    setFailed(true);
    callbacks.current.onLoadTimeout();
  }, []);

  // Google draws an iframe (or a div[role=button]) inside the box once it has loaded, whenever
  // that is: watched for, so a notice shown in the meantime goes away again. Every change is also
  // measured, because Google swaps in its personalized "Continue as <name>" button (taller than
  // the 40px one) when the browser is signed in to a Google account.
  const checkDrawn = useCallback(() => {
    const drawnElement = box.current?.querySelector<HTMLElement>('iframe, [role="button"]');
    if (drawnElement) measureButton(drawnElement);
    if (drawnRef.current) return true;
    if (!drawnElement) return false;
    drawnRef.current = true;
    keepFocus();
    setDrawn(true);
    if (failedRef.current) {
      failedRef.current = false;
      setFailed(false);
      callbacks.current.onRecovered?.();
    }
    return true;
  }, [keepFocus, measureButton]);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    checkDrawn();
    const observer = new MutationObserver(() => void checkDrawn());
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [checkDrawn]);

  // The first look can come before Google's button has its size; this catches the rest (a rotation,
  // a later swap to the personalized button).
  useEffect(() => {
    if (!drawn) return;
    const element = box.current?.querySelector<HTMLElement>('iframe, [role="button"]');
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => measureButton(element));
    observer.observe(element);
    return () => observer.disconnect();
  }, [drawn, measureButton]);

  // One timer per request for the script (the first, and each Try again).
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!checkDrawn()) fail();
    }, GOOGLE_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [attempt, checkDrawn, fail]);

  const retry = () => {
    keepFocus();
    failedRef.current = false;
    setFailed(false);
    callbacks.current.onRecovered?.();
    setAttempt((count) => count + 1);
  };

  return (
    <div
      ref={box}
      className={disabled ? 'pointer-events-none opacity-60' : undefined}
      aria-busy={disabled || undefined}
    >
      {/* AU Native (SPEC §4.10): the 52px row the secondary buttons use; the button inside is
          Google's own (its white "outline" theme, for the dark sign-in page; G logo and wording),
          never a copy of it. */}
      {/* tabIndex -1: where focus goes when Try again goes away under it (never <body>). */}
      <div
        ref={row}
        tabIndex={-1}
        data-gis-row=""
        className="relative flex min-h-[52px] items-center justify-start outline-none"
      >
        {/* 44px by default: Google's 40px button and its iframe's 2px margins. Anything Google
            stacks below while loading is clipped; sideways nothing is (the iframe reaches 10px
            past each side). The personalized "Continue as <name>" button is taller, so the box is
            given that height once Google has drawn it. Google's in-page button draws no focus ring
            in Firefox and Safari, so the box draws one for keyboard focus (white on the dark page,
            blue on the light column). */}
        <div
          data-gis-clip=""
          style={
            buttonHeight === GOOGLE_BUTTON_HEIGHT
              ? undefined
              : { height: buttonHeight + 2 * GOOGLE_BUTTON_MARGIN }
          }
          className="h-11 w-full overflow-y-clip rounded-[4px] py-0.5 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-white lg:has-[:focus-visible]:outline-blue"
        >
          {/* The nonce lets Google's injected <style> through the CSP (#31, security.md). A new
              `key` (Try again) mounts a new provider, which asks for the script again. */}
          <GoogleOAuthProvider
            key={attempt}
            clientId={clientId}
            locale={GOOGLE_LOCALE}
            nonce={cspNonce()}
            onScriptLoadError={fail}
          >
            {measured && (
              <GoogleLogin
                key={width ?? 'default'}
                onSuccess={({ credential }) => {
                  if (credential) onCredential(credential);
                  else onError();
                }}
                onError={onError}
                hosted_domain={AU_EMAIL_DOMAIN}
                text="continue_with"
                size="large"
                shape="rectangular"
                theme="outline"
                logo_alignment="center"
                width={width}
              />
            )}
          </GoogleOAuthProvider>
        </div>
        {/* Always on the page and empty once Google draws or fails: a live region that fills in
            is read out, so Try again is followed by "Loading Google sign-in…" (one that mounts
            with its text is not). Not role="status": the page's notice is the one status. Clicks
            go through to Google's button. */}
        <p
          aria-live="polite"
          className="pointer-events-none absolute inset-0 m-0 flex items-center justify-center text-white/70 lg:text-slate"
        >
          {!drawn && !failed ? 'Loading Google sign-in…' : ''}
        </p>
        {!drawn && failed && (
          <button
            ref={tryAgain}
            type="button"
            onClick={retry}
            className="absolute inset-x-0 top-1 inline-flex h-11 items-center justify-center gap-2 rounded-[4px] border border-white/60 font-semibold text-white hover:bg-white/10 lg:border-control lg:text-ink lg:hover:bg-offwhite"
          >
            <RotateCw aria-hidden="true" size={18} strokeWidth={2} className="shrink-0" />
            Try again
          </button>
        )}
      </div>
    </div>
  );
}
