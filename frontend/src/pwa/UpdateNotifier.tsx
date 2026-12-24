import { CircleAlert, RefreshCw } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { useToast } from '@/components/ui';
import { serviceWorkerUpdater, type ServiceWorkerUpdater } from './registerServiceWorker';

/**
 * How long Reload has to take the page away before the app says it did not. A swap to the new
 * version takes well under a second; this leaves room for a slow phone and a slow network.
 */
export const RELOAD_WAIT_MS = 10_000;

const OFFER = 'app-update';
const STATUS = 'app-update-status';

const reloadPage = () => window.location.reload();

/**
 * Shows "A new version of the app is ready" with a Reload button when the service worker has a
 * newer version waiting. It stays until it is dismissed or tapped: nothing reloads by itself, so a
 * booking in progress is never lost.
 *
 * Reload (review of #354, round 3b): focus goes back where it came from (the toast closes), and
 * "Reloading…" shows meanwhile. A page still here after RELOAD_WAIT_MS did not reload: no new
 * version took over, or the person chose "Stay on page" at the browser's "Leave site?" over an
 * unsaved draft. The app then says so, with Try again (a plain reload, which also brings the
 * offer back if the new version is still waiting).
 */
export function UpdateNotifier({
  updater = serviceWorkerUpdater,
  reload = reloadPage,
}: {
  updater?: ServiceWorkerUpdater;
  /** Reloads the page; `window.location.reload` in the app. */
  reload?: () => void;
}) {
  const ready = useSyncExternalStore(updater.subscribe, updater.getSnapshot, () => false);
  const toast = useToast();
  useEffect(() => {
    if (!ready) return;
    let timer: number | undefined;

    function waitForReload() {
      window.clearTimeout(timer);
      toast.show({ id: STATUS, message: 'Reloading…', icon: RefreshCw, duration: Infinity });
      timer = window.setTimeout(() => {
        toast.dismiss(STATUS);
        toast.show({
          id: OFFER,
          message: "The app didn't reload. Try again, or close the app and open it again.",
          icon: CircleAlert,
          tone: 'danger',
          action: {
            label: 'Try again',
            returnFocus: true,
            onClick: () => {
              reload();
              waitForReload();
            },
          },
        });
      }, RELOAD_WAIT_MS);
    }

    toast.show({
      id: OFFER,
      message: 'A new version of the app is ready.',
      icon: RefreshCw,
      duration: Infinity,
      action: {
        label: 'Reload',
        returnFocus: true,
        onClick: () => {
          updater.applyUpdate();
          waitForReload();
        },
      },
    });
    return () => {
      window.clearTimeout(timer);
      toast.dismiss(OFFER);
      toast.dismiss(STATUS);
    };
  }, [ready, toast, updater, reload]);
  return null;
}
