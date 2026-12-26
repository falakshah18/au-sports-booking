import {
  Component,
  Suspense,
  use,
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router';
import { useToastsShowing } from '@/components/ui';
import { ToastContext } from '@/components/ui/toast/toastContext';
import { installMemory } from './installMemory';
import { loadInstallSheetPanel } from './loadInstallSheetPanel';
import type InstallSheetPanelCard from './InstallSheetPanel';
import {
  clearInstallSheetRequest,
  markInstallCardUnavailable,
  noteInstallCardLoadFailed,
  promptInstall,
  useAppInstalled,
  useInstallGuide,
  useInstallState,
} from './installPrompt';

type PanelModule = { default: typeof InstallSheetPanelCard };

/**
 * The card itself (copy and icons) loads only when it is about to show, once per try
 * (InstallState.cardAttempt): a failed load stays failed, so a new try ("Install the app" tapped
 * after a failure) loads the file afresh. Within a try the load is shared, so a card that has
 * loaded shows at once on the next page. A failure is recorded as it happens, also when no page
 * shows the card by then (noteInstallCardLoadFailed), so the next tap is a new try.
 */
let panelLoad: { attempt: number; module: Promise<PanelModule> } | null = null;

function loadPanel(attempt: number): Promise<PanelModule> {
  if (panelLoad?.attempt !== attempt) {
    const module = loadInstallSheetPanel();
    module.catch(() => noteInstallCardLoadFailed(attempt));
    panelLoad = { attempt, module };
  }
  return panelLoad.module;
}

/** Said when "Install the app" was tapped and the card's code still could not load. */
export const INSTALL_CARD_FAILED_TEXT =
  "Couldn't load the install steps. Check your connection and try again.";
const INSTALL_CARD_FAILED_TOAST = 'install-card-failed';

function InstallSheetPanel({
  attempt,
  ...props
}: ComponentProps<PanelModule['default']> & { attempt: number }) {
  const { default: Panel } = use(loadPanel(attempt));
  const toast = use(ToastContext);
  // The card is here: an earlier "Couldn't load the install steps" is no longer true.
  useEffect(() => toast?.dismiss(INSTALL_CARD_FAILED_TOAST), [toast]);
  return <Panel {...props} />;
}

/**
 * The card's code failed to load (offline before it was cached, a stale deploy): the page carries
 * on without the card, never the app's error page (FRONTEND-15). React has already reported the
 * error; `onFailed` makes sure it is not tried again by itself (only "Install the app" tries
 * again, one new boundary per try).
 */
class PanelBoundary extends Component<
  { children: ReactNode; onFailed: () => void },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onFailed();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** The sign-in page: the popup asks on every visit until the app is installed. */
const SIGN_IN_PATH = '/login';
/** The first pages after sign-in (student and staff homes): it asks once per browser session. */
const HOME_PATHS: readonly string[] = ['/book', '/admin'];
/** How long a page is open before the popup appears (never in the first seconds). */
export const INSTALL_SHEET_DELAY_MS = 4000;

type Surface = 'sign-in' | 'home';

function surfaceFor(pathname: string): Surface | null {
  if (pathname === SIGN_IN_PATH) return 'sign-in';
  return HOME_PATHS.includes(pathname) ? 'home' : null;
}

const MODAL = '[aria-modal="true"]';

function subscribeToModals(onChange: () => void) {
  // Sheets and dialogs are portalled into <body>; any of them is marked aria-modal.
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-modal'],
  });
  return () => observer.disconnect();
}
const modalOpen = () => document.querySelector(MODAL) !== null;
const noSubscription = () => () => {};
const never = () => false;

/** Is a modal sheet or dialog open? Only watched while `active` (the popup is due). */
function useModalOpen(active: boolean): boolean {
  return useSyncExternalStore(
    active ? subscribeToModals : noSubscription,
    active ? modalOpen : never,
    never,
  );
}

/**
 * "Install the app": a small card at the bottom of the screen a few seconds after a page opens
 * (owner, 22 Dec 2026; small and at the bottom like naknav.in's, 23 Dec 2026).
 *
 * - In the installed app, or once the browser knows the app is installed: never, anywhere.
 * - In the browser: on the sign-in page every time it opens (the close X hides it for that visit
 *   to the page), and once per browser session on the first home page after sign-in (the
 *   student's Book a court or the staff home), remembered in sessionStorage.
 * - Browsers with an install API (Chrome, Edge, Samsung Internet) get one Install button; iPhones,
 *   iPads and browsers without it get one line saying what to tap (Share, Add to Home Screen).
 *
 * It never sits over a modal sheet (booking a court) or a toast (the "new version" toast), and it
 * does not block the page; shown by itself it takes no focus, asked for from the sign-in footer it
 * does (review of #354). Shown by itself it never covers the page's primary action (the sign-in
 * button, LB-1, keepClear.ts): on a screen too short for it to sit below that (a phone on its side,
 * very large text) it does not show by itself, and if the phone turns so it would, it steps aside
 * for the visit; "Install the app" still opens it. Escape or the X closes it. Mounted once, by
 * RootLayout; its state starts afresh on every page (the `key`), so closing lasts for one visit to
 * the page.
 */
export function InstallSheet() {
  const { pathname } = useLocation();
  return <InstallSheetOnPage key={pathname} surface={surfaceFor(pathname)} />;
}

function InstallSheetOnPage({ surface }: { surface: Surface | null }) {
  // cardUnavailable: its code could not load earlier in this page's life; no card, and no new try
  // by itself (FRONTEND-15). "Install the app" asks: each tap starts a new try (cardAttempt).
  const {
    canPrompt,
    requested,
    cardUnavailable: unavailable,
    cardAttempt: attempt,
  } = useInstallState();
  const installed = useAppInstalled();
  const guide = useInstallGuide();
  const toastsShowing = useToastsShowing();
  // After sign-in it asks once per browser session: already used up if it showed earlier.
  const [usedUp] = useState(() => surface === 'home' && installMemory.shownThisSession());
  const [due, setDue] = useState(false);
  const [closed, setClosed] = useState(false);
  // Shown by itself it would cover the page's primary action (LB-1): away for this visit.
  const [steppedAside, setSteppedAside] = useState(false);
  const toast = use(ToastContext);

  const variant = installed || unavailable ? null : canPrompt ? 'prompt' : guide;
  const automatic = variant !== null && surface !== null && !usedUp && !closed && !steppedAside;

  useEffect(() => {
    if (!automatic || due) return;
    const timer = window.setTimeout(() => setDue(true), INSTALL_SHEET_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [automatic, due]);

  // "Install the app" in the sign-in footer belongs to that page: leaving it drops the request.
  useEffect(() => clearInstallSheetRequest, []);

  const wanted = variant !== null && (requested || (automatic && due && !toastsShowing));
  const blocked = useModalOpen(wanted);
  const visible = wanted && !blocked;

  if (!visible || variant === null) return null;

  function close() {
    setClosed(true);
    clearInstallSheetRequest();
  }

  function install() {
    // Synchronous up to prompt(): the browser needs the tap itself.
    void promptInstall();
    setClosed(true);
  }

  function failed() {
    markInstallCardUnavailable();
    clearInstallSheetRequest();
    // After sign-in this was the session's one ask, as if it had shown: the next home page does not
    // load it again (also after a reload).
    if (surface === 'home') installMemory.rememberShown();
    // Someone tapped "Install the app": say it did not work, rather than nothing at all. One
    // message however often they tap (the same id replaces it); like every error toast it stays
    // until it is dismissed. Shown by itself, the card stays silent.
    if (requested) {
      toast?.show({
        id: INSTALL_CARD_FAILED_TOAST,
        tone: 'danger',
        message: INSTALL_CARD_FAILED_TEXT,
      });
    }
  }

  return (
    <PanelBoundary key={attempt} onFailed={failed}>
      <Suspense fallback={null}>
        <InstallSheetPanel
          attempt={attempt}
          variant={variant}
          onInstall={install}
          onClose={close}
          takeFocus={requested}
          // Shown by itself it never covers the page's primary action (the sign-in button): where
          // it would, it steps aside for this visit. Asked for ("Install the app"), it stays.
          onCovers={requested ? undefined : () => setSteppedAside(true)}
          // Seen once after sign-in: that was this session's one time (also if it goes unanswered).
          // Counted once it has really appeared, not when it was due (or stepped aside at once).
          onShown={surface === 'home' ? () => installMemory.rememberShown() : undefined}
        />
      </Suspense>
    </PanelBoundary>
  );
}
