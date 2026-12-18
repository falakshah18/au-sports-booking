/*
 * AU Sports Booking service worker (docs/05-decisions/ADR-015-installable-app-service-worker.md).
 *
 * What it does:
 *  - keeps the app shell and every built file, so the installed app opens at once and, offline,
 *    opens to the app's own "could not load" screens instead of the browser's dinosaur;
 *  - never touches /api/: bookings, ID photos and sign-in always come live from the server and are
 *    never written to a cache;
 *  - never takes over by itself. A new version waits until the student taps "Reload" (the page
 *    then sends SKIP_WAITING), so a page is never swapped under someone who is booking.
 *
 * The build (vite.config.ts → src/pwa/buildServiceWorker.ts) replaces the two placeholders below.
 * The file list holds only content-hashed names, so a changed app always means a changed worker.
 */
'use strict';

const BUILD_ID = '__BUILD_ID__';
const PRECACHE = JSON.parse('__PRECACHE_JSON__');

const CACHE_PREFIX = 'au-sports-';
const CACHE = CACHE_PREFIX + BUILD_ID;
const SHELL = '/index.html';

self.addEventListener('install', (event) => {
  // Ask the network, not the browser's HTTP cache, so the version is complete and consistent.
  // One failed file fails the install: the old version keeps running.
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })))),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/sw.js') return;

  if (request.mode === 'navigate') {
    event.respondWith(pageOrShell(request));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(keptFileOrNetwork(request));
  }
});

/** A page: the live one if the network answers, else the kept app shell. */
async function pageOrShell(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const cache = await caches.open(CACHE);
    return (await cache.match(SHELL)) || Response.error();
  }
}

/** A built file (its name has a hash, so a kept copy is never out of date). */
async function keptFileOrNetwork(request) {
  const cache = await caches.open(CACHE);
  // ignoreVary: a page's script and font requests differ from the stored ones in headers such as
  // Origin, and a host may answer "Vary: Origin"; a hashed file is the same bytes either way.
  const kept = await cache.match(request, { ignoreVary: true });
  if (kept) return kept;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') await cache.put(request, response.clone());
  return response;
}
