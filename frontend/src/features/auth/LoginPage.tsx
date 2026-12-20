import { lazy, Suspense, useRef, useState } from 'react';
import { CircleHelp, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import { CAMPUS_CAPTION, CAMPUS_PHOTO } from '@/components/brand/sportMeta';
import { Banner, Button } from '@/components/ui';
import { AU_EMAIL_DOMAIN } from '@/lib/constants';
import { env } from '@/lib/env';
import { useInstallPrompt } from './installPrompt';
import {
  GOOGLE_ERROR_COPY,
  GOOGLE_NOT_CONFIGURED_COPY,
  GOOGLE_NOT_LOADED_COPY,
  signInErrorMessage,
  useGoogleSignIn,
} from './useGoogleSignIn';

const GoogleSignInButton = lazy(() => import('./GoogleSignInButton'));
// Dev server only: `import.meta.env.DEV` is a build-time false in production, so Rollup drops this
// import (and the chunk). CI greps dist/ for "Developer sign-in" to keep it that way.
const DevSignIn = import.meta.env.DEV ? lazy(() => import('./DevSignIn')) : null;

/** Google's four-colour "G", for the mock button only (the real one is Google's own). */
function GoogleG() {
  return (
    <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/**
 * S01 — Sign in (AU Native, handoff SPEC §4.10): the University Centre photo, the title and one
 * action (Google, AU accounts only), then a quiet footer (EKI-style): help, the privacy notice,
 * "Install the app" when the browser offers it, and "© 2026 AU Sports · Ahmedabad, India".
 * Phones stack a full-bleed photo over the text. From md the photo is contained at about its real
 * size (AU's photos are 400px wide, so it is never blown up), above the text on tablets and
 * beside it from lg.
 */
export default function LoginPage() {
  const signIn = useGoogleSignIn();
  const install = useInstallPrompt();
  const [notice, setNotice] = useState<string | null>(null);
  // Set from the developer form's submit until the request settles: `isPending` only arrives with a
  // later render, so a double-click would otherwise send two sign-ins.
  const devSigningIn = useRef(false);
  function devSignIn(token: string) {
    if (devSigningIn.current) return;
    devSigningIn.current = true;
    setNotice(null);
    signIn.mutate(token, {
      onSettled: () => {
        devSigningIn.current = false;
      },
    });
  }
  const message = signIn.isError ? signInErrorMessage(signIn.error) : notice;

  return (
    <div className="flex min-h-dvh flex-col bg-white">
      <main
        id="main"
        className="flex-1 lg:flex lg:items-center lg:justify-center lg:px-10 lg:pt-16 lg:pb-10"
      >
        <div className="lg:grid lg:w-full lg:max-w-5xl lg:grid-cols-[minmax(0,27rem)_minmax(0,25rem)] lg:items-center lg:justify-between lg:gap-16">
          <figure className="m-0 md:mx-auto md:w-full md:max-w-md md:px-5 md:pt-12 lg:mx-0 lg:max-w-none lg:px-0 lg:pt-0">
            <div className="relative h-[min(388px,50dvh)] overflow-hidden md:aspect-[8/7] md:h-auto md:rounded-au">
              <img
                src={CAMPUS_PHOTO}
                alt=""
                className="block size-full object-cover object-[50%_40%]"
              />
              <div
                aria-hidden="true"
                className="absolute inset-x-0 top-0 h-[90px] bg-linear-to-b from-[rgba(20,22,26,0.5)] to-[rgba(20,22,26,0)]"
              />
              <p className="absolute top-[max(54px,calc(env(safe-area-inset-top)+20px))] left-5 font-display text-xl leading-none font-bold text-white md:top-6 md:left-6">
                AU Sports
              </p>
            </div>
            <figcaption className="flex justify-between gap-4 px-5 pt-2 text-[0.78125rem] leading-[1.4] text-slate md:px-0">
              <span>{CAMPUS_CAPTION}</span>
              <span className="shrink-0">Photo: AU</span>
            </figcaption>
          </figure>

          <div className="mx-auto w-full max-w-md px-5 lg:mx-0 lg:max-w-none lg:px-0">
            <p className="eyebrow-au mt-6 lg:mt-0">Ahmedabad University</p>
            <h1 className="mt-1 font-display text-[2.25rem] leading-[1.1] font-bold text-au-red lg:text-[2.75rem]">
              Book a court <br />
              on campus
            </h1>
            <p className="mt-3 text-[1.03125rem] leading-[1.45] text-charcoal">
              Ten sports, one booking app. Reserve the whole court, then invite your friends.
            </p>

            <div className="mt-6">
              {/* DEV first, so a production build drops the mock button entirely (check:dist). */}
              {import.meta.env.DEV && env.authMocked ? (
                <Button
                  variant="secondary"
                  fullWidth
                  loading={signIn.isPending}
                  onClick={() => signIn.mutate('mock-google-id-token')}
                  className="border-google-line!"
                >
                  {signIn.isPending ? (
                    'Signing you in…'
                  ) : (
                    // One line, like Google's own button; "(mock)" says it is the dev stand-in.
                    <span className="inline-flex items-center gap-[9px] whitespace-nowrap">
                      <GoogleG />
                      <span>
                        Continue with Google <span className="font-normal text-slate">(mock)</span>
                      </span>
                    </span>
                  )}
                </Button>
              ) : env.googleClientId ? (
                <Suspense
                  fallback={
                    <p className="flex min-h-[52px] items-center justify-center text-slate">
                      Loading Google sign-in…
                    </p>
                  }
                >
                  <GoogleSignInButton
                    clientId={env.googleClientId}
                    disabled={signIn.isPending}
                    onCredential={(credential) => {
                      setNotice(null);
                      signIn.mutate(credential);
                    }}
                    onError={() => setNotice(GOOGLE_ERROR_COPY)}
                    onLoadTimeout={() => setNotice(GOOGLE_NOT_LOADED_COPY)}
                  />
                </Suspense>
              ) : (
                <Banner
                  tone="danger"
                  variant="native"
                  title="Sign-in isn't available"
                  text={GOOGLE_NOT_CONFIGURED_COPY}
                />
              )}
            </div>

            <p className="mt-3 text-center text-[0.8125rem] text-slate">
              Use your @{AU_EMAIL_DOMAIN} account.
            </p>

            <div role="status" aria-live="polite" className="mt-3 text-center">
              {signIn.isPending && <p className="text-slate">Signing you in…</p>}
              {message && !signIn.isPending && (
                <p className="flex items-start justify-center gap-2 text-left font-semibold text-danger">
                  <TriangleAlert aria-hidden="true" size={20} className="mt-0.5 shrink-0" />
                  {message}
                </p>
              )}
            </div>

            {DevSignIn && env.devLogin && (
              <Suspense fallback={null}>
                <DevSignIn disabled={signIn.isPending} onSubmit={devSignIn} />
              </Suspense>
            )}

            <div className="mt-6 border-t border-line pt-3 text-[0.78125rem] text-slate">
              <p className="flex items-center gap-[7px]">
                <CircleHelp aria-hidden="true" size={15} strokeWidth={1.7} className="shrink-0" />
                Help: Sports office, ground floor, SAC
              </p>
              <div className="flex flex-wrap items-center justify-between gap-x-6">
                <Link
                  to="/privacy"
                  className="inline-flex min-h-11 items-center rounded-au text-au-red underline decoration-1 underline-offset-[3px]"
                >
                  How we use your data
                </Link>
                {install && (
                  <button
                    type="button"
                    onClick={() => void install()}
                    className="inline-flex min-h-11 items-center rounded-au text-au-red underline decoration-1 underline-offset-[3px]"
                  >
                    Install the app
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* EKI-style: one quiet line at the very bottom, in small slate caps. */}
      <footer className="mx-auto w-full max-w-md px-5 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:max-w-[69rem] lg:px-10 lg:pt-0 lg:pb-8">
        <div className="flex items-center justify-between gap-4 text-[0.6875rem] leading-none font-semibold tracking-[0.11em] text-slate uppercase lg:border-t lg:border-line lg:pt-5">
          <p>© {new Date().getFullYear()} AU Sports</p>
          <p>Ahmedabad, India</p>
        </div>
      </footer>
    </div>
  );
}
