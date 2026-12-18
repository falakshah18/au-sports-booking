import { RefreshCw } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { useToast } from '@/components/ui';
import { serviceWorkerUpdater, type ServiceWorkerUpdater } from './registerServiceWorker';

/**
 * Shows "A new version of the app is ready" with a Reload button when the service worker has a
 * newer version waiting. It stays until it is dismissed or tapped: nothing reloads by itself, so a
 * booking in progress is never lost.
 */
export function UpdateNotifier({
  updater = serviceWorkerUpdater,
}: {
  updater?: ServiceWorkerUpdater;
}) {
  const ready = useSyncExternalStore(updater.subscribe, updater.getSnapshot, () => false);
  const toast = useToast();
  useEffect(() => {
    if (!ready) return;
    const id = toast.show({
      id: 'app-update',
      message: 'A new version of the app is ready.',
      icon: RefreshCw,
      duration: Infinity,
      action: { label: 'Reload', onClick: updater.applyUpdate },
    });
    return () => toast.dismiss(id);
  }, [ready, toast, updater]);
  return null;
}
