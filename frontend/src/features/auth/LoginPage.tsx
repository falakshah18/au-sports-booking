import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { preconnect, preload } from 'react-dom';
import { Globe, Mail, Phone, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import auLogo from '@/assets/brand/au-logo.webp';
import auLogoReverse from '@/assets/brand/au-logo-reverse.webp';
import { CLEF_PAGE_URL } from '@/components/brand/SiteCredit';
import { CAMPUS_PHOTO, CAMPUS_PHOTO_PORTRAIT } from '@/components/brand/sportMeta';
import { Banner, Button } from '@/components/ui';
import {
  requestInstallSheet,
  useInstallGuide,
  useInstallOfferExpected,
  useInstallPrompt,
} from '@/features/install/installPrompt';
import { AU_EMAIL_DOMAIN } from '@/lib/constants';
import { cspNonce } from '@/lib/cspNonce';
import { env } from '@/lib/env';
import { GOOGLE_LOCALE } from './googleLocale';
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

/** Google's script, as GoogleSignInButton's provider asks for it (same URL, so one download). */
const GOOGLE_SCRIPT_URL = `https://accounts.google.com/gsi/client?hl=${GOOGLE_LOCALE}`;
/** The browser bar on phones and tablets: the dark page's own colour (Tailwind `signin`). */
const SIGNIN_THEME_COLOR = '#0b0c0c';

/**
 * Below lg the page is near-black, so the browser bar (Android status bar, Safari's tab bar) takes
 * that colour instead of the brand red, and gets it back when the page is left or the window
 * grows to the light desktop layout.
 */
function useSignInThemeColor() {
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta || typeof window.matchMedia !== 'function') return;
    const original = meta.content;
    const phoneLayout = window.matchMedia('(max-width: 1023.98px)');
    const apply = () => {
      meta.content = phoneLayout.matches ? SIGNIN_THEME_COLOR : original;
    };
    apply();
    phoneLayout.addEventListener('change', apply);
    return () => {
      phoneLayout.removeEventListener('change', apply);
      meta.content = original;
    };
  }, []);
}

/**
 * From lg the sign-in column is the box that scrolls. When what it holds gets shorter while it is
 * scrolled (a toast goes, and the room kept for it with it), the browser pulls the column back to
 * its new end, so everything on it, the Google button too, moves under the pointer (QA 26 Dec 2026,
 * round 3: 42 px at 1024 x 640 when the session toast timed out, more with two toasts). A 1 px
 * marker, out of the flow, keeps its bottom at the bottom of what is on screen: the column is never
 * shorter than where it is scrolled to, and the marker follows the reader back up.
 */
function useColumnHeldWhereScrolled() {
  const column = useRef<HTMLElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = column.current;
    const end = marker.current;
    if (!box || !end) return;
    const hold = () => {
      end.style.top = `${box.scrollTop + box.clientHeight - 1}px`;
    };
    hold();
    box.addEventListener('scroll', hold, { passive: true });
    window.addEventListener('resize', hold);
    return () => {
      box.removeEventListener('scroll', hold);
      window.removeEventListener('resize', hold);
    };
  }, []);
  return { column, marker };
}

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
  useSignInThemeColor();
  const googleButton = !(import.meta.env.DEV && env.authMocked) && Boolean(env.googleClientId);
  if (googleButton) {
    // Start on Google's script with the page, not after the button's own chunk has arrived.
    preconnect('https://accounts.google.com');
    preload(GOOGLE_SCRIPT_URL, { as: 'script', nonce: cspNonce() });
  }
  const privacyLink = useRef<HTMLAnchorElement>(null);
  const { column, marker: columnEnd } = useColumnHeldWhereScrolled();
  // The photo's file is set only once the <img> is inside <picture>: React sets attributes before
  // it attaches the element, and WebKit starts loading a `src` at once, so portrait phones
  // downloaded the landscape photo as well as their own (raters, 22 Dec 2026).
  const attachPhoto = useCallback((img: HTMLImageElement | null) => {
    if (img && !img.getAttribute('src')) img.src = CAMPUS_PHOTO;
  }, []);
  // Chrome, Edge, Samsung Internet: the browser's own install dialog. iPhone, iPad and browsers
  // without an install API: the popup with the Add to Home Screen steps.
  const install = useInstallPrompt();
  const installGuide = useInstallGuide();
  // Chrome, Edge, Samsung Internet, Opera: "Install the app" arrives with the browser's own
  // beforeinstallprompt, so the footer keeps its place from the first paint (see the row below).
  const installExpected = useInstallOfferExpected();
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
  // Each link's hit area (::after) is one footer row: 44px on touch screens (20px line + 12px
  // each side, rows padded to match), 24px with a mouse (the row pitch), so none overlap. The ring
  // sits 1px out, so it no longer covers the comma before the phone number.
  const linkClass =
    "cursor-pointer focus-visible:outline-offset-1 text-white/80 underline decoration-white/30 underline-offset-[3px] hover:decoration-white/70 lg:text-ink lg:decoration-ink/30 lg:hover:text-au-red lg:hover:decoration-au-red rounded-au relative after:absolute after:-inset-x-1 after:-inset-y-0.5 pointer-coarse:after:-inset-y-3 after:content-['']";
  // The help card's number and address below lg: the readable line under the card's label, in
  // full weight and near-white. From lg they are the same inline links the list has always had.
  const helpValueClass = `${linkClass} max-lg:mt-0 max-lg:block max-lg:text-[0.75rem] max-lg:leading-[1.05rem] max-lg:font-semibold max-lg:break-words max-lg:text-white max-lg:no-underline max-lg:hover:underline`;

  return (
    // max-lg white ring: the blue one is 2.9:1 on the dark page (WCAG 1.4.11); blue again on the
    // light desktop column.
    // max-lg scroll padding: a focused link is never left under the install card or a toast
    // (WCAG 2.4.11).
    <div className="relative flex h-dvh flex-col overflow-x-hidden overflow-y-auto bg-signin text-white max-lg:scroll-pb-[max(var(--install-card-space,0px),var(--toast-space,0px))] max-lg:[&_:focus-visible]:outline-white lg:grid lg:bg-au-offwhite lg:text-ink lg:grid-cols-[minmax(460px,42%)_1fr] lg:overflow-hidden">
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
            ref={attachPhoto}
            alt=""
            fetchPriority="high"
            decoding="async"
            className="signin-fade block size-full -translate-y-[8%] object-cover object-[56%_50%] lg:translate-y-0 lg:[-webkit-mask-image:none] lg:[mask-image:none]"
          />
        </picture>
        {/* A light veil over the whole photo, so the white text below never fights the bright
            parts of the city, and a soft shade at the top so the logo reads against the sky. */}
        <div className="absolute inset-0 bg-black/15 lg:hidden" />
        <div className="absolute inset-x-0 top-0 h-[22%] bg-[linear-gradient(180deg,rgb(0_0_0/0.46),rgb(0_0_0/0.14)_55%,rgb(0_0_0/0))] lg:hidden" />
      </figure>

      {/* At least the screen's height, and as tall as its content when that is taller (shrink-0:
          a landscape phone, 200% text), so the install card's spacer below always adds room. */}
      <main
        ref={column}
        id="main"
        // lg scroll padding: a focused footer link is scrolled clear of a toast (WCAG 2.4.11).
        // lg scrollbar gutter: a classic scrollbar (Chrome and Edge on Windows) takes 15 px, and
        // one that came with a toast's room narrowed the column, so Google drew its button again,
        // as the toast came and as it went (QA 26 Dec 2026, round 3); the gutter is always kept.
        // lg top padding: 40 px, less on a window under 624 px tall (16 px at 600), so 1024 x 600
        // fits the logo, the card and the footer without scrolling, "Install the app" too.
        className="relative flex min-h-full shrink-0 grow flex-col lg:col-start-1 lg:row-start-1 lg:h-dvh lg:min-h-0 lg:scroll-pb-[var(--toast-space,0px)] lg:overflow-y-auto lg:px-[clamp(2.5rem,4.5vw,4.5rem)] lg:pt-[clamp(1rem,calc(100dvh_-_36.5rem),2.5rem)] lg:[scrollbar-gutter:stable]"
      >
        {/* One column for everything, at most 400px: Google draws its button at most 400px
            wide, so the button, the text and the footer share both edges at every width. Phones
            narrower than 440px: the screen less 20px each side; wider: centred. z-[1] keeps the
            logo above the text scrim, which reaches up behind it on short screens. */}
        <div className="relative z-[1] mx-5 max-w-[400px] pt-[max(1.25rem,calc(env(safe-area-inset-top)+0.75rem))] min-[440px]:mx-auto min-[440px]:w-full lg:mx-0 lg:pt-0">
          {/* lazy: the logo the screen hides (display:none) is then never downloaded. */}
          <img
            src={auLogoReverse}
            alt="Ahmedabad University"
            width={150}
            height={54}
            loading="lazy"
            className="block h-auto w-[132px] lg:hidden"
          />
          {/* Desktop: the light column takes AU's full-colour logo (red mark, charcoal wordmark). */}
          <img
            src={auLogo}
            alt="Ahmedabad University"
            width={160}
            height={58}
            loading="lazy"
            className="hidden h-auto w-[160px] lg:block"
          />
        </div>

        {/* Below lg: pinned to the bottom (mt-auto) with at least 24px under the logo (pt-6), over
            a dark scrim, so the white text never sits on the bright part of the photo (short
            phones, landscape, 200% zoom: down to 1.0:1 before, raters 22 Dec 2026). From lg (25 Dec 2026)
            the headline lives in a white card centred in the column (lg:my-auto) — the card is the
            focal point, the way Google's and Notion's sign-in pages frame the one action — and
            the help footer is page furniture pinned to the bottom of the column (lg:flex-1), so
            the space around the card reads as margin, never as a void under the content. */}
        <div className="relative mt-auto flex flex-col pt-6 before:pointer-events-none before:absolute before:inset-x-0 before:-top-16 before:bottom-0 before:bg-[linear-gradient(180deg,rgb(11_12_12/0),rgb(11_12_12/0.62)_5.5rem,rgb(11_12_12/0.8)_9rem)] before:content-[''] lg:mt-0 lg:min-h-0 lg:flex-1 lg:pt-0 lg:before:hidden">
          {/* From lg, while a toast shows, the footer ends above it: the room under the footer
              grows by the extra the toast needs (the last spacer below). The column was centred
              in the space left, so the Google button jumped by half that as a toast came or
              went (QA 25 Dec 2026, round 2). This spacer starts at the same extra and grows like
              the one under the column, so the column's top stays where it was:
              (free - 2 x extra) / 2 + extra = free / 2 (the growing spacers leave the column's
              auto margins nothing). Short of space (free < 2 x extra) it and the room shrink
              alike, so the column still stays, and the room's inner box, which never shrinks,
              makes the column scroll by the rest (a 1024 x 640 laptop: about 40 px). The block's
              lg:min-h-0 keeps it the screen's height, never its spacers' base sizes. That scroll
              changes nothing else: the column keeps its scrollbar's gutter, and is held where it
              was scrolled when the toast goes (main, above). */}
          <div
            aria-hidden="true"
            className="hidden lg:block lg:grow lg:basis-[max(0px,calc(var(--toast-space,0px)_-_max(2rem,env(safe-area-inset-bottom))))]"
          />
          <div className="relative mx-5 max-w-[400px] min-[440px]:mx-auto min-[440px]:w-full lg:mx-0 lg:my-auto lg:rounded-[16px] lg:border lg:border-line lg:bg-white lg:px-[36px] lg:py-[clamp(20px,3.5dvh,32px)] lg:shadow-[0_1px_3px_rgba(0,0,0,0.06),0_16px_40px_rgba(0,0,0,0.07)]">
            {/* The short-screen size is for phones only: on a 1366x657 laptop it overrode the
              desktop size. The desktop size is capped by the card's inner width (400px less
              36px each side). The card's padding and corners are px, not rem, so 200% text
              zooms the words inside the card instead of squeezing the card narrower than its
              longest word; the padding also shrinks with the height, so a 1024x600 window
              still fits the footer without scrolling. */}
            <h1 className="font-display text-[clamp(2.25rem,10.6vw,2.875rem)] leading-[1.04] font-semibold tracking-[-0.02em] max-lg:[@media(max-height:660px)]:text-[2rem] lg:font-bold lg:text-au-red lg:text-[clamp(2rem,4.8dvh,3rem)]">
              Book a court <br />
              on campus.
            </h1>
            <p className="mt-3 max-w-[40ch] text-[1.0625rem] leading-[1.45] text-white/85 max-lg:[@media(max-height:660px)]:text-[0.9375rem] lg:mt-4 lg:max-w-none lg:text-charcoal lg:text-[1.0625rem]">
              Reserve courts and sports facilities on the Ahmedabad University campus, and invite
              fellow students to join you.
            </p>

            {/* The page's one action: the install card never covers it (LB-1, keepClear.ts). On a
                phone held sideways or with very large text it does not show by itself, as it
                would sit over this button. */}
            <div
              data-install-card-keep-clear=""
              className="mt-6 lg:mt-[clamp(1.25rem,3.5dvh,2rem)]"
            >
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
                    <p className="flex h-[52px] items-center justify-center text-white/70 lg:text-slate">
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
                    // The button turned up after all, or Try again: the notice no longer applies.
                    onRecovered={() =>
                      setNotice((current) => (current === GOOGLE_NOT_LOADED_COPY ? null : current))
                    }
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

            <p className="mt-3 text-center text-sm text-white/60 lg:mt-3 lg:text-left lg:text-sm lg:text-slate">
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
          <div aria-hidden="true" className="hidden lg:block lg:grow lg:basis-0" />
          {/* From lg: the room a toast needs beyond the footer's own padding (see the spacer at
              the top), drawn after the footer (order-last) though it comes before it here, so the
              footer stays the column's last element. It shrinks like that spacer when space is
              short; its inner box keeps the full room, so the column scrolls far enough to bring
              the footer above the toast. */}
          <div
            aria-hidden="true"
            data-toast-room=""
            className="hidden lg:order-last lg:block lg:min-h-0 lg:basis-[max(0px,calc(var(--toast-space,0px)_-_max(2rem,env(safe-area-inset-bottom))))]"
          >
            <div className="lg:h-[max(0px,calc(var(--toast-space,0px)_-_max(2rem,env(safe-area-inset-bottom))))]" />
          </div>

          {/* Help: the official help points, then the sports page, privacy and install. On touch
            screens every row is 44px tall (each link's hit area fills its row). On a desktop it
            ends above a toast while one shows (F-10, 25 Dec 2026: "A new version of the app is
            ready" sat over Privacy), touch screen or not: the touch padding is for phones and
            tablets only (max-lg; it came later in the stylesheet and won on an iPad held
            sideways, round 2), and the safe area counts. */}
          <footer className="relative mx-5 mt-7 flex max-w-[400px] flex-col gap-2 border-t border-white/12 pt-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] text-[0.8125rem] text-white/55 min-[440px]:mx-auto min-[440px]:w-full max-lg:border-t-0 lg:mx-0 lg:mt-4 lg:gap-2.5 lg:border-line-strong lg:pt-5 lg:pb-[max(2rem,env(safe-area-inset-bottom))] lg:text-slate pointer-coarse:gap-0 pointer-coarse:pt-1 max-lg:pointer-coarse:pb-[max(0.25rem,env(safe-area-inset-bottom))]">
            {/* The two official help points. Below lg they are one bordered card on a single row
                (30 Dec 2026, the condensed footer): the phone icon and Help Desk with its number
                and place, the mail icon and Sports Office with its address, then the globe that
                opens the University's sports page, divided by hairlines. A 320px phone is too
                narrow for the icons, so they step aside there and the address keeps its room.
                From lg it is the table-like list it has always been:
                two columns, label then detail, no card. The globe stays outside the list: a dl
                holds only terms and their definitions. */}
            <div className="max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:overflow-hidden max-lg:rounded-2xl max-lg:border max-lg:border-white/15 lg:contents">
              <dl className="m-0 flex flex-col max-lg:grid max-lg:grid-cols-[auto_minmax(0,1fr)] lg:grid lg:grid-cols-[max-content_1fr] lg:gap-x-[18px] lg:gap-y-1 lg:leading-5 lg:pointer-coarse:gap-y-0">
                <div className="max-lg:grid max-lg:grid-cols-[auto_minmax(0,1fr)] max-lg:content-center max-lg:items-center max-lg:gap-x-2 max-lg:py-2 max-lg:pr-2.5 max-lg:pl-3 lg:contents">
                  <Phone
                    aria-hidden="true"
                    size={18}
                    strokeWidth={1.75}
                    className="shrink-0 text-white/65 max-lg:col-start-1 max-lg:row-span-2 max-[359px]:hidden lg:hidden"
                  />
                  <dt className="text-white/60 max-lg:col-start-2 max-lg:text-[0.6875rem] max-lg:leading-4 lg:font-semibold lg:text-charcoal lg:pointer-coarse:py-3">
                    Help Desk
                  </dt>
                  <dd className="m-0 min-w-0 max-lg:col-start-2 lg:text-ink lg:pointer-coarse:py-3">
                    <span className="hidden lg:inline">University Centre, </span>
                    <a
                      href={`tel:+91${HELP_DESK_PHONE.replace(/^0|\s/g, '')}`}
                      className={helpValueClass}
                    >
                      {HELP_DESK_PHONE}
                    </a>
                    <span className="block text-white/45 max-lg:text-[0.6875rem] max-lg:leading-4 lg:hidden">
                      University Centre
                    </span>
                  </dd>
                </div>
                <div className="max-lg:grid max-lg:grid-cols-[auto_minmax(0,1fr)] max-lg:content-center max-lg:items-center max-lg:gap-x-2 max-lg:border-l max-lg:border-white/15 max-lg:py-2 max-lg:pr-2.5 max-lg:pl-3 lg:contents">
                  <Mail
                    aria-hidden="true"
                    size={18}
                    strokeWidth={1.75}
                    className="shrink-0 text-white/65 max-lg:col-start-1 max-lg:row-span-2 max-[359px]:hidden lg:hidden"
                  />
                  <dt className="text-white/60 max-lg:col-start-2 max-lg:text-[0.6875rem] max-lg:leading-4 lg:font-semibold lg:text-charcoal lg:pointer-coarse:py-3">
                    Sports Office
                  </dt>
                  <dd className="m-0 min-w-0 max-lg:col-start-2 lg:text-ink lg:pointer-coarse:py-3">
                    <a href={`mailto:${SPORTS_OFFICE_EMAIL}`} className={helpValueClass}>
                      sports@
                      <wbr />
                      ahduni.edu.in
                    </a>
                  </dd>
                </div>
              </dl>
              {/* The card's own cell below lg: the globe, with a 44px tap area. */}
              <div className="max-lg:grid max-lg:place-items-center max-lg:border-l max-lg:border-white/15 max-lg:px-0.5 lg:hidden">
                <a
                  href={SPORTS_PAGE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Sports at Ahmedabad University"
                  className="grid size-11 place-items-center rounded-full text-white/70 hover:bg-white/10 hover:text-white focus-visible:outline-offset-2"
                >
                  <Globe aria-hidden="true" size={20} strokeWidth={1.75} />
                </a>
              </div>
            </div>
            <div className="mt-1.5 border-t border-white/12 pt-1.5 pointer-coarse:mt-0 pointer-coarse:pt-0 max-lg:mt-0 max-lg:border-t-0 max-lg:pt-0 lg:border-line-strong">
              {/* Both footer rows wrap (24 Dec 2026; left-aligned 25 Dec 2026): on one nowrap line, "Sports at Ahmedabad
                  University" + "Install the app" + "Privacy · Terms" is wider than a phone (and
                  than the 400px desktop column). Every item hangs on the same left edge —
                  Privacy/Terms wraps onto its own line instead of floating to the right — and
                  each wrapped line keeps the 44px touch pitch on coarse pointers: this row's
                  py-3 + 24px gap match each link's ::after hit area. Below lg the three links are
                  centred (they are the page's last words, not a list to scan). */}
              <div className="flex flex-wrap items-baseline justify-center gap-x-7 gap-y-1 leading-5 pointer-coarse:gap-y-6 pointer-coarse:py-3 lg:justify-start lg:gap-x-[18px]">
                <a
                  href={SPORTS_PAGE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${linkClass} hidden lg:inline`}
                >
                  Sports at Ahmedabad University
                </a>
                {install || installGuide ? (
                  <button
                    type="button"
                    onClick={(event) => {
                      if (!install) {
                        // The steps card (iPhone and co.): focus moves into it, so it is read out.
                        // It takes focus itself as it opens; one already showing (by itself, or
                        // asked for before) is focused here (InstallSheetPanel). Focus is put on
                        // this button first: Safari does not focus a tapped one, and the card sends
                        // focus back to where it came from as it closes (round 5, student-r4-3).
                        event.currentTarget.focus({ preventScroll: true });
                        requestInstallSheet();
                        document.querySelector<HTMLElement>('[data-install-card]')?.focus();
                        return;
                      }
                      // The browser's dialog uses the event up and this button goes: focus moves to
                      // the next link first, so it never falls to <body> (WCAG 2.4.3).
                      privacyLink.current?.focus();
                      void install();
                    }}
                    className={`${linkClass} font-semibold lg:font-normal`}
                  >
                    Install the app
                  </button>
                ) : (
                  installExpected && (
                    // The slot "Install the app" will take: invisible, same word and classes, so
                    // the row wraps exactly as it will with the link. Without it the link arriving
                    // after first paint pushed the card and footer up 44px on a phone (Lighthouse
                    // CLS 0.1703 against the 0.1 budget, 28 Dec 2026). Kept while the prompt is
                    // used or the app installed, so the footer does not jump then either.
                    <span
                      aria-hidden="true"
                      data-install-slot=""
                      className={`${linkClass} invisible font-semibold lg:font-normal`}
                    >
                      Install the app
                    </span>
                  )
                )}
                {/* Below lg the three links sit on one centred line, as the design has them
                    (30 Dec 2026): "Install the app", then the pair, never pushed to the right
                    edge. The pair keeps its two words on one line, so a narrow screen wraps it
                    whole rather than splitting it. */}
                <div className="flex shrink-0 items-baseline gap-2.5 whitespace-nowrap max-lg:gap-7">
                  <Link ref={privacyLink} to="/privacy" className={linkClass}>
                    Privacy
                  </Link>
                  <span
                    aria-hidden="true"
                    className="hidden text-white/35 lg:inline lg:text-slate/60"
                  >
                    ·
                  </span>
                  <Link to="/terms" className={linkClass}>
                    Terms
                  </Link>
                </div>
              </div>
              {/* One line, "Developed by the Centre for Learning Futures" (30 Dec 2026): only the name
                  is the link to the Centre's page ("the" stays outside the underline), so a wrapped
                  line can only break between its words and no separator is ever left at an edge.
                  Centred below lg with the links above it, one paragraph of text so its own lines
                  wrap by word. */}
              <div className="mt-1.5 flex items-center justify-center border-t border-white/12 pt-1.5 leading-5 pointer-coarse:mt-0 pointer-coarse:min-h-11 pointer-coarse:border-t-0 pointer-coarse:pt-0 max-lg:border-t-0 lg:justify-start lg:border-line-strong">
                <p className="text-center lg:text-left">
                  <span className="text-white/60 lg:text-slate">Developed by the </span>
                  <a
                    href={CLEF_PAGE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={linkClass}
                  >
                    Centre for Learning Futures
                  </a>
                </p>
              </div>
            </div>
          </footer>
        </div>
        {/* Keeps the column from being pulled back as it gets shorter (useColumnHeldWhereScrolled). */}
        <div
          ref={columnEnd}
          aria-hidden="true"
          data-scroll-keeper=""
          className="pointer-events-none invisible absolute left-0 hidden h-px w-px lg:block"
        />
      </main>

      {/* While the install card or a toast shows (features/install, layouts/useToastSpace), the
          page's scroll area ends in a space as tall as it, so the help footer and "Install the
          app" (and the Google button, when the card was asked for) can all be scrolled above it;
          nothing on the page moves when it appears. Phones and tablets only: from lg the card
          sits over the photo and the footer itself ends above a toast. */}
      <div
        aria-hidden="true"
        data-install-card-spacer=""
        className="h-[max(var(--install-card-space,0px),var(--toast-space,0px))] shrink-0 lg:hidden"
      />
    </div>
  );
}
