// CI guard: a production build must not contain the MSW mock backend or its service worker, and
// must fit the Content-Security-Policy nginx sends (#31, docs/04-engineering/security.md).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const problems = [];

if (!existsSync(dist)) {
  console.error('dist/ not found: run `pnpm build` first.');
  process.exit(1);
}
if (existsSync(join(dist, 'mockServiceWorker.js')))
  problems.push('dist/mockServiceWorker.js exists');

// Markers that only appear in the MSW library or our mock code.
const MARKERS = [
  'mockServiceWorker',
  'setupWorker',
  'Mock persona',
  'mock-csrf-token',
  'mock-google-id-token',
];
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (/\.(js|mjs|html|css)$/.test(name)) {
      const text = readFileSync(full, 'utf8');
      for (const marker of MARKERS)
        if (text.includes(marker)) problems.push(`${full} contains "${marker}"`);
    }
  }
}
walk(dist);

// The service worker (ADR-015): written by the build and filled in. It keeps the shell, the
// manifest and every file index.html loads (so the installed app opens offline), and nothing
// else on install (a lazy page is kept when first used, ADR-016's cost note). Image preloads are
// the exception: each is the sign-in photo for one kind of screen, and the page keeps the one it
// used (precacheList in src/pwa/buildServiceWorker.ts).
if (!existsSync(join(dist, 'sw.js'))) problems.push('dist/sw.js is missing');
else {
  const sw = readFileSync(join(dist, 'sw.js'), 'utf8');
  if (sw.includes('__BUILD_ID__') || sw.includes('__PRECACHE_JSON__'))
    problems.push('dist/sw.js still has a placeholder');
  const listed = JSON.parse(/JSON\.parse\('(\[.*?\])'\)/.exec(sw)?.[1] ?? '[]');
  const index = readFileSync(join(dist, 'index.html'), 'utf8');
  const imagePreload = (tag) => /\brel="preload"/.test(tag) && /\bas="image"/.test(tag);
  const shell = index.replace(/<link\b[^>]*>/g, (tag) => (imagePreload(tag) ? '' : tag));
  const loaded = [...shell.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  for (const url of listed)
    if (/\.webp$/.test(url) && /university-centre-aerial/.test(url))
      problems.push(
        `dist/sw.js keeps the sign-in photo ${url} on install (the page keeps its own)`,
      );
  for (const must of ['/index.html', '/manifest.webmanifest', ...loaded])
    if (!listed.includes(must)) problems.push(`dist/sw.js does not keep ${must}`);
  for (const url of listed)
    if (!existsSync(join(dist, url))) problems.push(`dist/sw.js keeps ${url}, which is not built`);
  if (listed.some((url) => url.startsWith('/api')))
    problems.push('dist/sw.js would keep something under /api');
}
// Pictures ship as WebP (22 Dec 2026; the University's logo is back since 20 Dec, so #107's
// "no logo file" check is gone). The only PNGs are the app icons that index.html and the web
// manifest name: Apple touch icons and PWA manifests need PNG. No JPEG, GIF or other PNG.
{
  const indexHtml = readFileSync(join(dist, 'index.html'), 'utf8');
  const manifestPath = join(dist, 'manifest.webmanifest');
  const manifest = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : '';
  const icons = new Set(
    [...`${indexHtml}\n${manifest}`.matchAll(/\/assets\/([^"'\s)]+\.png)/g)].map((m) => m[1]),
  );
  for (const name of readdirSync(join(dist, 'assets'))) {
    if (/\.(jpe?g|gif|bmp|tiff?)$/i.test(name))
      problems.push(`dist/assets/${name} is not WebP: convert it (see src/assets)`);
    else if (/\.png$/i.test(name) && !icons.has(name))
      problems.push(`dist/assets/${name} is a PNG but not an app icon: convert it to WebP`);
  }
}

if (problems.length) {
  console.error(`The production build has problems:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('dist/ is clean: no mock worker, no MSW code.');

// --- The CSP (script-src 'self' + Google; style-src 'self' + nonce; font-src 'self'; connect-src
// 'self' + Google; no 'unsafe-inline' scripts, no 'unsafe-eval'). A violation here would be blocked
// in the browser, usually without anyone noticing in development (Vite's dev server has no CSP).
const csp = [];
const html = readFileSync(join(dist, 'index.html'), 'utf8');
for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
  if (!/\bsrc=/.test(attrs) || body.trim()) csp.push('index.html has an inline <script>');
}
if (/<style\b/i.test(html)) csp.push('index.html has an inline <style>');
if (/\sstyle=/i.test(html)) csp.push('index.html has a style="" attribute');
if (/\son[a-z]+=/i.test(html)) csp.push('index.html has an inline event handler');
for (const [, url] of html.matchAll(/\b(?:src|href)="([^"]*)"/gi)) {
  if (!url.startsWith('/') || url.startsWith('//'))
    csp.push(`index.html loads ${url} (not 'self')`);
}
if ((html.match(/<meta name="csp-nonce" content="__CSP_NONCE__" \/>/g) ?? []).length !== 1)
  csp.push(
    'index.html needs exactly one <meta name="csp-nonce" content="__CSP_NONCE__" /> for nginx',
  );

const files = [];
(function list(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) list(full);
    else files.push(full);
  }
})(dist);
const text = (f) => readFileSync(f, 'utf8');
for (const file of files.filter((f) => f.endsWith('.css'))) {
  const css = text(file);
  if (/url\(\s*['"]?data:(?:font|application\/(?:x-)?font)/i.test(css))
    csp.push(
      `${file} inlines a font as data: (font-src is 'self' only; raise no assetsInlineLimit)`,
    );
  if (
    /url\(\s*['"]?(?:https?:)?\/\//i.test(css) ||
    /@import\s+(?:url\()?['"]?(?:https?:)?\/\//i.test(css)
  )
    csp.push(`${file} loads from another origin`);
}
const scripts = files.filter((f) => /\.(js|mjs)$/.test(f));
// heic2any's Blob worker calls `new Function` and would hang under the CSP (imagePipeline.ts).
if (scripts.some((f) => text(f).includes('__heic2any__worker')))
  csp.push('heic2any is in the production bundle; its worker needs unsafe-eval and hangs');
// browser-image-compression's worker loads its library from our /assets/, not from jsDelivr.
const libUrl = scripts
  .map((f) => /["'`](\/assets\/browser-image-compression-[\w-]+\.js)["'`]/.exec(text(f))?.[1])
  .find(Boolean);
if (!libUrl || !existsSync(join(dist, libUrl)))
  csp.push('the self-hosted browser-image-compression library (libURL) is missing from /assets/');
// The API base as built into the bundle, not as this process sees it: deploy.sh sets
// VITE_API_BASE_URL for `pnpm build` only. On 20 Dec 2026 a Git Bash build on Windows rewrote
// "/api/v1" into "C:/Program Files/Git/api/v1" and every API call failed in production.
const builtBases = [
  ...new Set(
    scripts.flatMap((f) =>
      [...text(f).matchAll(/apiBaseUrl:\s*["'`]([^"'`]*)["'`]/g)].map((m) => m[1]),
    ),
  ),
];
if (builtBases.length === 0) csp.push('the API base (apiBaseUrl) was not found in the bundle');
for (const apiBase of builtBases) {
  if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(apiBase))
    csp.push(
      `the API base "${apiBase}" is another origin or a file path; connect-src only allows 'self'`,
    );
  else if (!apiBase.startsWith('/'))
    csp.push(`the API base "${apiBase}" is not a path on this site`);
}

if (csp.length) {
  console.error(`The production build breaks the Content-Security-Policy:\n- ${csp.join('\n- ')}`);
  process.exit(1);
}
console.log('dist/ fits the Content-Security-Policy.');
