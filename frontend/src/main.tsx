import '@fontsource/playfair-display/latin-700.css';
import '@fontsource/source-sans-3/latin-400.css';
import '@fontsource/source-sans-3/latin-600.css';
import '@fontsource/source-sans-3/latin-700.css';
import './styles/index.css';
// Catches `beforeinstallprompt` early (it can fire before any page has loaded), for the install
// popup and "Install the app" on the sign-in page.
import './features/install/installPrompt';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { env } from './lib/env';
import { reloadOnStaleChunk } from './pwa/reloadOnStaleChunk';
import { serviceWorkerUpdater } from './pwa/registerServiceWorker';

async function enableMocking() {
  // Inline env check (not `env.useMocks`, which the bundler cannot fold) so production builds drop
  // the mock code entirely. Dev only; VITE_MOCK_AREAS may still turn it off (empty list).
  if (!import.meta.env.DEV || import.meta.env.VITE_USE_MOCKS !== 'true') return;
  if (!env.useMocks) return;
  const { startMockWorker } = await import('./mocks/browser');
  await startMockWorker();
}

reloadOnStaleChunk({
  target: window,
  reload: () => window.location.reload(),
  storage: window.sessionStorage,
  now: () => Date.now(),
});

void enableMocking()
  .catch((error: unknown) => console.error('[mocks] Could not start the mock backend.', error))
  .then(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    // Production only: `pnpm dev` already runs the mock worker (MSW) on this scope.
    if (import.meta.env.PROD) void serviceWorkerUpdater.start();
  });
