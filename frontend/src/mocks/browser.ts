import { getResponse } from 'msw';
import { setupWorker } from 'msw/browser';
import { handlers } from './handlers';
import { ensureMockCsrfCookie } from './utils';

export const worker = setupWorker(...handlers);

/**
 * Fallback when a Service Worker can't be registered (plain-http LAN address on a phone,
 * embedded browsers, some private modes): route `window.fetch` through the same handlers.
 * `<img src>` requests are not intercepted in this mode.
 */
function patchFetch(): void {
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await getResponse(handlers, new Request(input, init));
    return response ?? originalFetch(input, init);
  };
}

/** Start the mock backend (called from main.tsx only when VITE_USE_MOCKS === 'true'). */
export async function startMockWorker(): Promise<void> {
  ensureMockCsrfCookie();
  try {
    await worker.start({
      onUnhandledRequest: 'bypass',
      serviceWorker: { url: '/mockServiceWorker.js' },
      quiet: true,
    });
    console.info(
      '[mocks] MSW mock backend running. Use the "Mock persona" button to switch users.',
    );
  } catch (error) {
    console.warn('[mocks] Service Worker unavailable; mocking window.fetch instead.', error);
    patchFetch();
  }
}
