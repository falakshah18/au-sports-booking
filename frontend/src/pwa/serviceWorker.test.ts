/* eslint-disable @typescript-eslint/require-await -- the fakes mimic promise-returning browser APIs */
/**
 * The service worker (src/pwa/sw.js), run in a small fake of a worker's global scope. It must
 * keep the app shell for offline launches, never touch the API, wait for the student before it
 * takes over a page that is open, and clean up the caches of older versions.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import template from './sw.js?raw';
import { renderServiceWorker } from './buildServiceWorker';

type Handler = (event: never) => void;

class FakeRequest {
  url: string;
  method: string;
  mode: string;
  cache?: string;
  constructor(
    input: string | FakeRequest,
    init: { method?: string; mode?: string; cache?: string } = {},
  ) {
    this.url =
      typeof input === 'string' ? new URL(input, 'https://sports.example').href : input.url;
    this.method = init.method ?? 'GET';
    this.mode = init.mode ?? 'cors';
    this.cache = init.cache;
  }
}

class FakeResponse {
  body: string;
  ok: boolean;
  type: string;
  headers: { get: (name: string) => string | null };
  constructor(body: string, ok = true, type = 'basic', contentType = 'text/javascript') {
    this.body = body;
    this.ok = ok;
    this.type = type;
    this.headers = {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null),
    };
  }
  clone() {
    return new FakeResponse(this.body, this.ok, this.type, this.headers.get('content-type') ?? '');
  }
  static error() {
    return new FakeResponse('error', false, 'error');
  }
}

class FakeCache {
  entries = new Map<string, FakeResponse>();
  addAll = vi.fn(async (requests: FakeRequest[]) => {
    for (const request of requests)
      this.entries.set(new URL(request.url).pathname, new FakeResponse(`precached ${request.url}`));
  });
  match = vi.fn(async (request: FakeRequest | string, _options?: { ignoreVary?: boolean }) => {
    const url = typeof request === 'string' ? request : request.url;
    return this.entries.get(new URL(url, 'https://sports.example').pathname);
  });
  put = vi.fn(async (request: FakeRequest, response: FakeResponse) => {
    this.entries.set(new URL(request.url).pathname, response);
  });
}

function loadWorker(
  files = ['/index.html', '/manifest.webmanifest', '/assets/app-abc.js', '/assets/app-abc.css'],
) {
  const handlers = new Map<string, Handler>();
  const caches = new Map<string, FakeCache>();
  const fetchMock = vi.fn<(request: FakeRequest) => Promise<FakeResponse>>();
  const scope = {
    location: { origin: 'https://sports.example' },
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: vi.fn(async () => undefined),
    clients: { claim: vi.fn(async () => undefined) },
  };
  const cacheStorage = {
    open: async (name: string) => {
      if (!caches.has(name)) caches.set(name, new FakeCache());
      return caches.get(name)!;
    },
    keys: async () => [...caches.keys()],
    delete: vi.fn(async (name: string) => caches.delete(name)),
  };
  const { source, buildId } = renderServiceWorker(template, files);
  // The worker source is a script, not a module: running it in a fake scope is the whole point.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call
  new Function('self', 'caches', 'fetch', 'Request', 'Response', 'URL', source)(
    scope,
    cacheStorage,
    fetchMock,
    FakeRequest,
    FakeResponse,
    URL,
  );

  /** Fire an event that waits for a promise (install, activate, message). */
  async function fire(type: string, event: Record<string, unknown> = {}) {
    const waits: Promise<unknown>[] = [];
    handlers.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) } as never);
    await Promise.all(waits);
  }
  /** Fire a fetch event; `answer` is what the worker gave to respondWith, or undefined. */
  async function fetchEvent(request: FakeRequest) {
    let answer: Promise<FakeResponse> | undefined;
    handlers.get('fetch')?.({
      request,
      respondWith: (p: Promise<FakeResponse>) => (answer = p),
    } as never);
    return answer === undefined ? undefined : await answer;
  }
  return { scope, caches, cacheStorage, fetchMock, fire, fetchEvent, buildId, handlers, source };
}

describe('renderServiceWorker', () => {
  it('puts the file list and a build id into the template, and leaves no placeholder behind', () => {
    const { source, buildId } = renderServiceWorker(template, ['/assets/a-1.js', '/index.html']);
    expect(source).not.toContain('__BUILD_ID__');
    expect(source).not.toContain('__PRECACHE_JSON__');
    expect(source).toContain(buildId);
    expect(source).toContain('/assets/a-1.js');
  });

  it('changes the id when any built file changes, even one it does not keep', () => {
    const kept = ['/index.html', '/assets/entry-1.js'];
    const a = renderServiceWorker(template, kept, [...kept, '/assets/AdminPage-1.js']).buildId;
    const b = renderServiceWorker(template, kept, [...kept, '/assets/AdminPage-2.js']).buildId;
    expect(a).not.toBe(b);
    // ...and keeps only the files it was given.
    const { source } = renderServiceWorker(template, kept, [...kept, '/assets/AdminPage-1.js']);
    expect(source).not.toContain('AdminPage');
  });

  it('gives the same id for the same files in any order, and a new one when a file changes', () => {
    const a = renderServiceWorker(template, ['/assets/a-1.js', '/index.html']).buildId;
    expect(renderServiceWorker(template, ['/index.html', '/assets/a-1.js']).buildId).toBe(a);
    expect(renderServiceWorker(template, ['/index.html', '/assets/a-2.js']).buildId).not.toBe(a);
  });

  it('refuses a file name that could break out of the script', () => {
    expect(() => renderServiceWorker(template, ["/assets/a'1.js"])).toThrow(/file name/i);
    expect(() => renderServiceWorker(template, ['/assets/a\\1.js'])).toThrow(/file name/i);
    expect(() => renderServiceWorker(template, ['assets/no-slash.js'])).toThrow(/file name/i);
  });
});

describe('install', () => {
  it('keeps the app shell and the files it names, re-asking the server only for unhashed ones', async () => {
    const w = loadWorker();
    await w.fire('install');
    const cache = w.caches.get(`au-sports-${w.buildId}`)!;
    const asked = cache.addAll.mock.calls[0][0];
    expect(asked.map((r) => new URL(r.url).pathname).sort()).toEqual([
      '/assets/app-abc.css',
      '/assets/app-abc.js',
      '/index.html',
      '/manifest.webmanifest',
    ]);
    // index.html and the manifest have stable names: ask the server. A hashed file can never be
    // stale, and the page has just downloaded it, so the browser cache answers (no second download).
    const mode = Object.fromEntries(asked.map((r) => [new URL(r.url).pathname, r.cache]));
    expect(mode).toEqual({
      '/index.html': 'reload',
      '/manifest.webmanifest': 'reload',
      '/assets/app-abc.js': 'default',
      '/assets/app-abc.css': 'default',
    });
  });

  it('does not take over by itself: a new version waits until the student agrees', async () => {
    const w = loadWorker();
    await w.fire('install');
    expect(w.scope.skipWaiting).not.toHaveBeenCalled();
  });

  it('fails the install when a file cannot be kept, so the old version stays', async () => {
    const w = loadWorker();
    const cache = await w.cacheStorage.open(`au-sports-${w.buildId}`);
    cache.addAll.mockRejectedValueOnce(new Error('404'));
    await expect(w.fire('install')).rejects.toThrow('404');
  });
});

describe('messages', () => {
  it('takes over only when asked with SKIP_WAITING', async () => {
    const w = loadWorker();
    await w.fire('message', { data: { type: 'SOMETHING_ELSE' } });
    await w.fire('message', { data: null });
    await w.fire('message', { data: 'SKIP_WAITING' });
    expect(w.scope.skipWaiting).not.toHaveBeenCalled();
    await w.fire('message', { data: { type: 'SKIP_WAITING' } });
    expect(w.scope.skipWaiting).toHaveBeenCalledTimes(1);
  });
});

describe('keeping what the page already loaded', () => {
  it('keeps the /assets/ files the page names, from the browser cache, and nothing else', async () => {
    const w = loadWorker();
    await w.fire('install');
    const cache = w.caches.get(`au-sports-${w.buildId}`)!;
    const added: FakeRequest[] = [];
    cache.addAll.mockClear();
    (cache as unknown as { add: (r: FakeRequest) => Promise<void> }).add = vi.fn(
      async (r: FakeRequest) => {
        added.push(r);
      },
    );
    await w.fire('message', {
      data: {
        type: 'KEEP',
        urls: [
          'https://sports.example/assets/BookPage-1.js',
          'https://sports.example/assets/font-2.woff2',
          'https://sports.example/api/v1/me',
          'https://evil.example/assets/x.js',
          'https://sports.example/assets/../index.html',
          'https://sports.example/sw.js',
          42,
        ],
      },
    });
    expect(added.map((r) => new URL(r.url).pathname)).toEqual([
      '/assets/BookPage-1.js',
      '/assets/font-2.woff2',
    ]);
    expect(added.every((r) => r.cache === 'default')).toBe(true);
  });

  it('ignores a list that is not a list, and caps a very long one', async () => {
    const w = loadWorker();
    await w.fire('install');
    const cache = w.caches.get(`au-sports-${w.buildId}`)!;
    const add = vi.fn(async () => undefined);
    (cache as unknown as { add: typeof add }).add = add;
    await w.fire('message', { data: { type: 'KEEP', urls: 'nope' } });
    expect(add).not.toHaveBeenCalled();
    const many = Array.from({ length: 500 }, (_, i) => `https://sports.example/assets/f${i}.js`);
    await w.fire('message', { data: { type: 'KEEP', urls: many } });
    expect(add).toHaveBeenCalledTimes(200);
  });

  it('a file that cannot be kept does not break the others', async () => {
    const w = loadWorker();
    await w.fire('install');
    const cache = w.caches.get(`au-sports-${w.buildId}`)!;
    const add = vi.fn(async () => undefined).mockRejectedValueOnce(new Error('gone'));
    (cache as unknown as { add: typeof add }).add = add;
    await expect(
      w.fire('message', {
        data: {
          type: 'KEEP',
          urls: ['https://sports.example/assets/a.js', 'https://sports.example/assets/b.js'],
        },
      }),
    ).resolves.toBeUndefined();
    expect(add).toHaveBeenCalledTimes(2);
  });
});

describe('activate', () => {
  it('deletes the caches of older versions, keeps its own and other apps, and claims the pages', async () => {
    const w = loadWorker();
    await w.cacheStorage.open('au-sports-old1');
    await w.cacheStorage.open('au-sports-old2');
    await w.cacheStorage.open('someone-elses-cache');
    await w.cacheStorage.open(`au-sports-${w.buildId}`);
    await w.fire('activate');
    expect([...w.caches.keys()].sort()).toEqual(
      [`au-sports-${w.buildId}`, 'someone-elses-cache'].sort(),
    );
    expect(w.scope.clients.claim).toHaveBeenCalledTimes(1);
  });
});

describe('fetch: what it never touches', () => {
  it.each([
    ['a POST', new FakeRequest('/assets/app-abc.js', { method: 'POST' })],
    ['a cross-origin file', new FakeRequest('https://accounts.google.com/gsi/client')],
    ['the API', new FakeRequest('/api/v1/me')],
    ['the API root', new FakeRequest('/api')],
    ['a page that is an API link', new FakeRequest('/api/v1/admin/export', { mode: 'navigate' })],
    ['an ID card photo', new FakeRequest('/api/v1/admin/users/1/id-photos/front')],
    ['the worker itself', new FakeRequest('/sw.js')],
    [
      'an invite link (the server preview page)',
      new FakeRequest('/invite?venue=1', { mode: 'navigate' }),
    ],
    ['an invite preview picture', new FakeRequest('/invite/card.jpg?venue=1')],
    ['an unhashed file', new FakeRequest('/robots.txt')],
    ['an encoded API path', new FakeRequest('/%61pi/v1/me')],
    ['an encoded API page', new FakeRequest('/%61pi/v1/admin/export', { mode: 'navigate' })],
    ['an encoded asset path', new FakeRequest('/assets/%2e%2e/secret.js')],
  ])('lets %s go straight to the network', async (_name, request) => {
    const w = loadWorker();
    expect(await w.fetchEvent(request)).toBeUndefined();
    expect(w.fetchMock).not.toHaveBeenCalled();
  });

  it('never writes anything the API says into a cache', async () => {
    const w = loadWorker();
    await w.fire('install');
    const cache = w.caches.get(`au-sports-${w.buildId}`)!;
    await w.fetchEvent(new FakeRequest('/api/v1/me'));
    expect(cache.put).not.toHaveBeenCalled();
  });
});

describe('fetch: pages', () => {
  const page = () => new FakeRequest('/book', { mode: 'navigate' });

  it('shows the live page when the network answers', async () => {
    const w = loadWorker();
    await w.fire('install');
    w.fetchMock.mockResolvedValueOnce(new FakeResponse('live page'));
    expect((await w.fetchEvent(page()))?.body).toBe('live page');
  });

  it('shows the kept app shell when the phone is offline', async () => {
    const w = loadWorker();
    await w.fire('install');
    w.fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    expect((await w.fetchEvent(page()))?.body).toBe('precached https://sports.example/index.html');
  });

  it('answers with a plain network error, not a wrong page, if nothing was kept yet', async () => {
    const w = loadWorker();
    w.fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    const answer = await w.fetchEvent(page());
    expect(answer?.type).toBe('error');
  });

  it('does not use a cache left by an older version for the shell', async () => {
    const w = loadWorker();
    const old = await w.cacheStorage.open('au-sports-old1');
    old.entries.set('/index.html', new FakeResponse('OLD SHELL'));
    w.fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    expect((await w.fetchEvent(page()))?.type).toBe('error');
  });
});

describe('fetch: built files under /assets/', () => {
  const file = () => new FakeRequest('/assets/app-abc.js');

  it('answers from the kept copy without asking the network', async () => {
    const w = loadWorker();
    await w.fire('install');
    expect((await w.fetchEvent(file()))?.body).toContain('/assets/app-abc.js');
    expect(w.fetchMock).not.toHaveBeenCalled();
  });

  it('finds its kept copy even when the host answered "Vary: Origin"', async () => {
    const w = loadWorker();
    await w.fire('install');
    await w.fetchEvent(file());
    const cache = w.caches.get(`au-sports-${w.buildId}`)!;
    expect(cache.match).toHaveBeenCalledWith(expect.anything(), { ignoreVary: true });
  });

  it('fetches a file it does not have, and keeps it for next time', async () => {
    const w = loadWorker();
    await w.fire('install');
    w.fetchMock.mockResolvedValueOnce(new FakeResponse('lazy chunk'));
    const answer = await w.fetchEvent(new FakeRequest('/assets/chunk-9.js'));
    expect(answer?.body).toBe('lazy chunk');
    const cache = w.caches.get(`au-sports-${w.buildId}`)!;
    expect(cache.put).toHaveBeenCalledTimes(1);
  });

  it('does not keep a failed answer such as a 404', async () => {
    const w = loadWorker();
    await w.fire('install');
    w.fetchMock.mockResolvedValueOnce(new FakeResponse('nope', false));
    const answer = await w.fetchEvent(new FakeRequest('/assets/gone.js'));
    expect(answer?.ok).toBe(false);
    expect(w.caches.get(`au-sports-${w.buildId}`)!.put).not.toHaveBeenCalled();
  });

  it('does not keep a page of HTML under a file name (a host that answers 200 for anything)', async () => {
    const w = loadWorker();
    await w.fire('install');
    w.fetchMock.mockResolvedValueOnce(
      new FakeResponse('<html>app</html>', true, 'basic', 'text/html; charset=utf-8'),
    );
    const answer = await w.fetchEvent(new FakeRequest('/assets/gone-after-release.js'));
    expect(answer?.body).toBe('<html>app</html>');
    expect(w.caches.get(`au-sports-${w.buildId}`)!.put).not.toHaveBeenCalled();
  });

  it('does not keep an opaque or redirected answer', async () => {
    const w = loadWorker();
    await w.fire('install');
    w.fetchMock.mockResolvedValueOnce(new FakeResponse('x', true, 'opaque'));
    await w.fetchEvent(new FakeRequest('/assets/odd.js'));
    expect(w.caches.get(`au-sports-${w.buildId}`)!.put).not.toHaveBeenCalled();
  });
});

describe('the worker source', () => {
  beforeEach(() => undefined);
  it('does not cache anything under /api/ by name, and never calls skipWaiting outside a message', () => {
    const { source } = loadWorker();
    const skips = source.match(/skipWaiting\(\)/g) ?? [];
    expect(skips).toHaveLength(1);
    expect(source).not.toMatch(/cache\.put\([^)]*api/i);
  });
});
