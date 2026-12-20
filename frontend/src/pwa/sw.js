/*
 * AU Sports Booking service worker (docs/05-decisions/ADR-015-installable-app-service-worker.md).
 *
 * What it does:
 *  - keeps the app shell and the files index.html loads, so the installed app opens at once and,
 *    offline, opens to the app's own "could not load" screens instead of the browser's dinosaur.
 *    Other built files (lazy pages) are kept the first time they are used, so no one downloads
 *    pages they never open;
 *  - never touches /api/: bookings, ID photos and sign-in always come live from the server and are
 *    never written to a cache; nor /invite (the server's link-preview page and picture);
 *  - never takes over by itself. A new version waits until the student taps "Reload" (the page
 *    then sends SKIP_WAITING), so a page is never swapped under someone who is booking.
 *
 * The build (vite.config.ts → src/pwa/buildServiceWorker.ts) replaces the two placeholders below.
 * The build id is made from every built file's content-hashed name, so a changed app always
 * means a changed worker.
 */
'use strict';

const BUILD_ID = '__BUILD_ID__';
const PRECACHE = JSON.parse('__PRECACHE_JSON__');

const CACHE_PREFIX = 'au-sports-';
const CACHE = CACHE_PREFIX + BUILD_ID;
const SHELL = '/index.html';
// The most files one KEEP message may add (the whole app is under 100 files).
const KEEP_MAX = 200;

self.addEventListener('install', (event) => {
  // index.html and the manifest keep their names across releases: ask the server for them. A
  // hashed file never changes and the page has usually just downloaded it, so the browser cache
  // may answer (no second download). One failed file fails the install: the old version stays.
  const request = (url) =>
    new Request(url, { cache: url.startsWith('/assets/') ? 'default' : 'reload' });
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE.map(request))));
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data) return;
  if (data.type === 'SKIP_WAITING') self.skipWaiting();
  else if (data.type === 'KEEP') event.waitUntil(keepLoaded(data.urls));
});

/**
 * On a first visit the page loads its files before this worker controls it, so they were never
 * seen here. The page then names the built files it loaded; keep them (from the browser cache,
 * no second download) so the app also opens offline. Only same-origin /assets/ files.
 */
async function keepLoaded(urls) {
  if (!Array.isArray(urls)) return;
  const cache = await caches.open(CACHE);
  const wanted = urls
    .filter((url) => typeof url === 'string')
    .map((url) => new URL(url, self.location.origin))
    .filter(
      (url) =>
        url.origin === self.location.origin &&
        url.pathname.startsWith('/assets/') &&
        !url.pathname.includes('..'),
    )
    .slice(0, KEEP_MAX);
  await Promise.all(
    wanted.map(async (url) => {
      if (await cache.match(url.href, { ignoreVary: true })) return;
      await cache.add(new Request(url.href, { cache: 'default' })).catch(() => undefined);
    }),
  );
}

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
  // An encoded or dot-segment path (/%61pi/..., /assets/%2e%2e/...) is never ours to answer:
  // no app route or built file has one, and it could slip past the /api check below.
  if (url.pathname.includes('%') || url.pathname.includes('/.')) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/sw.js') return;
  // Invite friends link previews (ADR-018) are the server's page and picture, never the app's.
  if (url.pathname === '/invite' || url.pathname.startsWith('/invite/')) return;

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
  if (isBuiltFile(response)) await cache.put(request, response.clone());
  return response;
}

/**
 * A plain 200 that is a built file. A host that answers a missing file with the app's page
 * (HTML, 200) must never have that page kept under a script's name.
 */
function isBuiltFile(response) {
  const type = (response.headers.get('content-type') || '').toLowerCase();
  return response.ok && response.type === 'basic' && !type.startsWith('text/html');
}
