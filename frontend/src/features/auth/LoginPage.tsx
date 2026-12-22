import { lazy, Suspense, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import auLogo from '@/assets/brand/au-logo.webp';
import auLogoReverse from '@/assets/brand/au-logo-reverse.webp';
import { CAMPUS_PHOTO, CAMPUS_PHOTO_PORTRAIT } from '@/components/brand/sportMeta';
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

/** Ahmedabad University's official sports page (Office of the Dean of Students). */
const SPORTS_PAGE_URL =
  'https://ahduni.edu.in/academics/schools-centres/office-of-the-dean-of-students/student-life/sports-and-athletics/';
/** Help points from the Sports Handbook 2026-27: bookings and equipment go through the Help Desk. */
const HELP_DESK_PHONE = '079 6191 1001';
const SPORTS_OFFICE_EMAIL = 'sports@ahduni.edu.in';

/**
 * S01 — Sign in. A dark, full-bleed page: on phones and tablets the University Centre photo fills
 * the top at its own proportions (so it stays sharp) and fades into the page; the title, one line,
 * the one action (Google, AU accounts only) and the help footer sit below it, in thumb reach. From
 * lg the text is a column on the left and the photo fills the right. AU's official reverse logo
 * (white, approved for dark grounds in AU's brand guidelines) replaces the wordmark. One screen on
 * every device; the page only scrolls if the text alone is taller than the screen.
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
  const linkClass =
    "text-white/80 underline decoration-white/30 underline-offset-[3px] hover:decoration-white/70 lg:text-ink lg:decoration-ink/30 lg:hover:text-au-red lg:hover:decoration-au-red rounded-au relative after:absolute after:-inset-x-1 after:-inset-y-1 after:content-['']";

  return (
    <div className="relative flex h-dvh flex-col overflow-x-hidden overflow-y-auto bg-signin text-white lg:grid lg:bg-au-offwhite lg:text-ink lg:grid-cols-[minmax(460px,42%)_1fr] lg:overflow-hidden">
      {/* The photo: decorative, nothing written over it on desktop. */}
      <figure
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 m-0 h-[min(100%,153.6vw)] overflow-hidden lg:relative lg:col-start-2 lg:row-start-1 lg:h-dvh"
      >
        {/* Portrait phones (box narrower than 4:5) show only the middle of the aerial, so they get
            that crop (790 × 930, the same pixels and the same framing): about 100 KB, not 220. */}
        <picture className="contents">
          <source
            media="(max-width: 1023px) and (max-aspect-ratio: 4/5)"
            srcSet={CAMPUS_PHOTO_PORTRAIT}
            type="image/webp"
          />
          <img
            src={CAMPUS_PHOTO}
            alt=""
            fetchPriority="high"
            decoding="async"
            className="signin-fade block size-full -translate-y-[8%] object-cover object-[56%_50%] lg:translate-y-0 lg:[-webkit-mask-image:none] lg:[mask-image:none]"
          />
        </picture>
        {/* A soft shade at the top so the white logo reads against the sky. */}
        <div className="absolute inset-x-0 top-0 h-[22%] bg-[linear-gradient(180deg,rgb(0_0_0/0.46),rgb(0_0_0/0.14)_55%,rgb(0_0_0/0))] lg:hidden" />
      </figure>

      <main
        id="main"
        className="relative flex min-h-full flex-1 flex-col lg:col-start-1 lg:row-start-1 lg:h-dvh lg:min-h-0 lg:overflow-y-auto lg:px-[clamp(2.5rem,4.5vw,4.5rem)] lg:pt-10"
      >
        <div className="px-5 pt-[max(1.25rem,env(safe-area-inset-top))] md:mx-auto md:w-[min(100%-2.5rem,30rem)] md:px-0 lg:mx-0 lg:w-auto lg:pt-0">
          <img
            src={auLogoReverse}
            alt="Ahmedabad University"
            width={150}
            height={54}
            className="block h-auto w-[150px] lg:hidden"
          />
          {/* Desktop: the light column takes AU's full-colour logo (red mark, charcoal wordmark). */}
          <img
            src={auLogo}
            alt="Ahmedabad University"
            width={160}
            height={58}
            className="hidden h-auto w-[160px] lg:block"
          />
        </div>

        <div className="mt-auto px-5 md:mx-auto md:w-[min(100%-2.5rem,30rem)] md:px-0 lg:mx-0 lg:my-auto lg:w-full lg:max-w-[26rem]">
          <h1 className="font-display text-[clamp(2.125rem,10vw,2.625rem)] leading-[1.04] font-semibold tracking-[-0.02em] lg:font-bold lg:text-au-red [@media(max-height:660px)]:text-[2rem] lg:text-[clamp(2.5rem,6.6dvh,4rem)]">
            Book a court{' '}
            <br />
            on campus.
          </h1>
          <p className="mt-2.5 max-w-[34ch] text-base leading-[1.45] text-white/85 lg:mt-4 lg:max-w-none lg:text-charcoal [@media(max-height:660px)]:text-[0.9375rem] lg:text-[1.0625rem]">
            Reserve courts and sports facilities on the Ahmedabad University campus, and invite
            fellow students to join you.
          </p>

          <div className="mt-[1.125rem] lg:mt-[clamp(1.25rem,3.5dvh,2rem)]">
            {/* DEV first, so a production build drops the mock button entirely (check:dist). */}
            {import.meta.env.DEV && env.authMocked ? (
              <Button
                variant="secondary"
                fullWidth
                loading={signIn.isPending}
                onClick={() => signIn.mutate('mock-google-id-token')}
                className="rounded-[4px]! border-white! bg-white! text-[#1f1f1f]! hover:bg-white/90! lg:border-[#dadce0]!"
              >
                {signIn.isPending ? (
                  'Signing you in…'
                ) : (
                  // One line, like Google's own button; "(mock)" says it is the dev stand-in.
                  <span className="inline-flex items-center gap-3 whitespace-nowrap">
                    <GoogleG />
                    <span>
                      Continue with Google{' '}
                      <span className="font-normal text-[#1f1f1f]/60">(mock)</span>
                    </span>
                  </span>
                )}
              </Button>
            ) : env.googleClientId ? (
              <Suspense
                fallback={
                  <p className="flex min-h-[52px] items-center justify-center text-white/70 lg:text-slate">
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

          <p className="mt-2.5 text-[0.8125rem] text-white/65 lg:mt-3 lg:text-sm lg:text-slate">
            Use your official @{AU_EMAIL_DOMAIN} account.
          </p>

          <div role="status" aria-live="polite" className="[&:not(:empty)]:mt-3">
            {signIn.isPending && <p className="text-white/70 lg:text-slate">Signing you in…</p>}
            {message && !signIn.isPending && (
              <p className="flex items-start gap-2 font-semibold text-[#ffb4ab] lg:text-danger">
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
        </div>

        {/* Help: the official help points, then the sports page, privacy and install. */}
        <footer className="mx-5 mt-4 flex flex-col gap-2 border-t border-white/12 lg:border-line-strong pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] text-xs text-white/55 lg:text-slate md:mx-auto md:w-[min(100%-2.5rem,30rem)] lg:mx-0 lg:w-full lg:max-w-[26rem] lg:gap-2.5 lg:pt-5 lg:pb-8 lg:text-[0.8125rem]">
          <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-[18px] gap-y-[5px]">
            <dt className="text-white/60 lg:font-semibold lg:text-charcoal">Help Desk</dt>
            <dd className="m-0 text-white/80 lg:text-ink">
              University Centre,{' '}
              <a href={`tel:+91${HELP_DESK_PHONE.replace(/^0|\s/g, '')}`} className={linkClass}>
                {HELP_DESK_PHONE}
              </a>
            </dd>
            <dt className="text-white/60 lg:font-semibold lg:text-charcoal">Sports Office</dt>
            <dd className="m-0">
              <a href={`mailto:${SPORTS_OFFICE_EMAIL}`} className={linkClass}>
                {SPORTS_OFFICE_EMAIL}
              </a>
            </dd>
          </dl>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-[18px] gap-y-1">
            <a
              href={SPORTS_PAGE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={linkClass}
            >
              Sports at Ahmedabad University
            </a>
            {install && (
              <button type="button" onClick={() => void install()} className={linkClass}>
                Install the app
              </button>
            )}
            <Link to="/privacy" className={`${linkClass} ml-auto`}>
              Privacy
            </Link>
            <p className="hidden text-white/45 lg:block lg:basis-full lg:pt-1 lg:text-slate">
              © {new Date().getFullYear()} Ahmedabad University
            </p>
          </div>
        </footer>
      </main>
    </div>
  );
}
