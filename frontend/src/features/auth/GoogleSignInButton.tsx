import { GoogleLogin, GoogleOAuthProvider } from '@react-oauth/google';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AU_EMAIL_DOMAIN } from '@/lib/constants';
import { cspNonce } from '@/lib/cspNonce';

/** Google draws its button at most 400px wide. */
export const GOOGLE_MAX_WIDTH = 400;

/** How long to wait for Google's script to draw its button before saying it couldn't load. */
export const GOOGLE_LOAD_TIMEOUT_MS = 8000;

export interface GoogleSignInButtonProps {
  clientId: string;
  disabled?: boolean;
  onCredential: (credential: string) => void;
  /** Google's own `onError` (popup closed, FedCM refused, …). */
  onError: () => void;
  /** The button never appeared (script blocked or offline). */
  onLoadTimeout: () => void;
}

/**
 * Google's rendered "Continue with Google" button. The provider (and so Google's script,
 * accounts.google.com/gsi/client) is mounted here only, i.e. only on /login. A custom button
 * through `useGoogleLogin` would give an OAuth access token, not the ID token the API verifies.
 */
export default function GoogleSignInButton({
  clientId,
  disabled,
  onCredential,
  onError,
  onLoadTimeout,
}: GoogleSignInButtonProps) {
  const box = useRef<HTMLDivElement>(null);
  // Google's button is a fixed-width iframe: ask for the column's width (up to Google's 400px) so
  // it lines up with the text above it. jsdom has no layout (0), so tests get Google's default.
  const [width, setWidth] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const measured = Math.floor(box.current?.clientWidth ?? 0);
    if (measured > 0) setWidth(Math.min(GOOGLE_MAX_WIDTH, measured));
  }, []);
  const timeoutRef = useRef(onLoadTimeout);
  useEffect(() => {
    timeoutRef.current = onLoadTimeout;
  });

  useEffect(() => {
    const timer = setTimeout(() => {
      // Google draws an iframe (or a div[role=button]) inside the container once it has loaded.
      if (!box.current?.querySelector('iframe, [role="button"]')) timeoutRef.current();
    }, GOOGLE_LOAD_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    // The nonce lets Google's injected <style> through the CSP (#31, security.md).
    <GoogleOAuthProvider clientId={clientId} locale="en-IN" nonce={cspNonce()}>
      <div
        ref={box}
        className={disabled ? 'pointer-events-none opacity-60' : undefined}
        aria-busy={disabled || undefined}
      >
        {/* AU Native (SPEC §4.10): the 52px row the secondary buttons use; the button inside is
            Google's own (its white "outline" theme, for the dark sign-in page; G logo and wording), never a copy of it. */}
        <div className="flex min-h-[52px] items-center justify-center">
          <GoogleLogin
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
        </div>
      </div>
    </GoogleOAuthProvider>
  );
}
