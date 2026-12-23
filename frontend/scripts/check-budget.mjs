// CI guard: performance budget (issue #93). Run after `pnpm build`:
//   node scripts/check-budget.mjs [dist directory, default ../dist]
// Everything is measured in BYTES of the production build, never in time, so the result is the
// same on a slow or busy CI runner as on a laptop (no flaky timing thresholds). JS and CSS are
// budgeted gzipped (gzip level 9, Node's zlib; brotli is printed for information only); fonts by
// file count. Decimal kilobytes: 1 KB = 1000 bytes.
//
// "First visit to a route" = the entry chunk and modulepreloads in index.html, the route's lazy
// page chunk, the chunks that page loads on first render (ROUTES[...].extra), and every chunk
// those import statically. Chunks reached only through `import()` (heic2any on the photos step,
// other pages) are not counted. Route chunks are found by file name (<Page>-<hash>.js) and static
// imports by regex on the minified output; if the bundler's output shape changes, the script
// fails loudly ("could not find the chunk") rather than passing quietly.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';

export const KB = 1000; // the issue's "KB"; bundlers and size-limit report decimal kilobytes
export const BUDGET = {
  routes: { '/login': 200 * KB, '/book': 200 * KB, '/admin': 250 * KB },
  css: 35 * KB,
  // Source Sans 3 400/600/700 (UI) and Playfair Display 400/700 (titles; 600 maps to 700). The
  // reading pages used Roboto 400 from 21 to 23 Dec 2026 (6 files); they now use the body font.
  // Each woff2 is fetched only by pages whose text uses it.
  woff2Files: 5,
};
// Route -> lazy page chunk prefix, and chunks the page loads right after its first render.
export const ROUTES = {
  '/login': { page: 'LoginPage', extra: ['GoogleSignInButton'] },
  '/book': { page: 'BookPage', extra: [] },
  '/admin': { page: 'StaffHomePage', extra: [] },
};
// "Loaded only where needed" (#93): never in the first-visit graph of the routes listed. Found by
// chunk file name, and by a string from the library's own code (not its name: a chunk that only
// lazy-loads a library mentions its file name) in case the bundler inlines it
// into another chunk (where the file name would not show it).
const ALL = Object.keys(ROUTES);
export const PRELOADED_FONTS = ['source-sans-3-latin-400', 'source-sans-3-latin-600'];
export const LAZY_ONLY = [
  { name: 'heic2any', file: 'heic2any', marker: 'libheif', routes: ALL },
  {
    name: 'browser-image-compression',
    file: 'browser-image-compression',
    marker: 'imageCompressionLibUrl',
    routes: ALL,
  },
  { name: 'recharts', file: 'recharts', marker: 'recharts-wrapper', routes: ALL },
  { name: 'msw', file: 'msw', marker: 'mockServiceWorker', routes: ALL },
  {
    name: '@react-oauth/google',
    file: null,
    marker: 'accounts.google.com/gsi/client',
    routes: ['/book', '/admin'],
  },
];
const STATIC_IMPORT_RE = /(?:\bfrom|\bimport)\s*"(\.\/[^"]+\.js)"/g; // `import(` has a paren: not matched

const fmt = (n) => `${(n / KB).toFixed(1)} KB`;

/** Measure `dist` against BUDGET. Returns the table rows, the summary lines and the problems. */
export function checkBudget(dist) {
  const assets = join(dist, 'assets');
  const indexHtml = join(dist, 'index.html');
  if (!existsSync(assets) || !existsSync(indexHtml))
    return { rows: [], lines: [], problems: [`${dist} has no build: run \`pnpm build\` first.`] };

  const files = readdirSync(assets);
  const cache = new Map();
  const read = (f) => {
    if (!cache.has(f)) cache.set(f, readFileSync(join(assets, f)));
    return cache.get(f);
  };
  const gz = (f) => gzipSync(read(f), { level: 9 }).length;
  const br = (f) => brotliCompressSync(read(f)).length;

  const html = readFileSync(indexHtml, 'utf8');
  const base = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]);
  const named = (prefix) => {
    const found = files.filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.js'));
    return found.length === 1 ? found[0] : undefined;
  };
  const graph = (roots) => {
    const seen = new Set();
    const visit = (f) => {
      if (seen.has(f) || !files.includes(f)) return;
      seen.add(f);
      for (const m of read(f).toString('utf8').matchAll(STATIC_IMPORT_RE)) visit(m[1].slice(2));
    };
    roots.forEach(visit);
    return [...seen];
  };

  const problems = [];
  const rows = [];
  const lines = [];
  if (base.length === 0)
    problems.push('index.html loads no script from /assets/: is this a Vite build?');

  for (const [route, { page, extra }] of Object.entries(ROUTES)) {
    const wanted = [page, ...extra];
    const missing = wanted.filter((p) => !named(p));
    if (missing.length) {
      problems.push(
        `${route}: could not find exactly one chunk for ${missing.join(', ')}; update ROUTES in scripts/check-budget.mjs`,
      );
      continue;
    }
    const chunks = graph([...base, ...wanted.map(named)]);
    const sizes = chunks.map((f) => ({ f, gzip: gz(f) })).sort((a, b) => b.gzip - a.gzip);
    const gzip = sizes.reduce((s, c) => s + c.gzip, 0);
    const raw = chunks.reduce((s, f) => s + read(f).length, 0);
    const brotli = chunks.reduce((s, f) => s + br(f), 0);
    const budget = BUDGET.routes[route];
    rows.push({
      route,
      chunks: chunks.length,
      raw: fmt(raw),
      gzip: fmt(gzip),
      brotli: fmt(brotli),
      budget: fmt(budget),
    });
    if (gzip > budget) {
      const biggest = sizes
        .slice(0, 3)
        .map((c) => `${c.f} ${fmt(c.gzip)}`)
        .join(', ');
      problems.push(
        `${route}: first-visit JS is ${fmt(gzip)} gzipped, over the ${fmt(budget)} budget by ${fmt(gzip - budget)} (largest: ${biggest})`,
      );
    }
    for (const lib of LAZY_ONLY) {
      if (!lib.routes.includes(route)) continue;
      for (const f of chunks) {
        const byName = lib.file !== null && f.toLowerCase().startsWith(`${lib.file}-`);
        const byCode = read(f).includes(lib.marker);
        if (byName || byCode)
          problems.push(
            `${route}: ${lib.name} is in the first visit (${f}); load it lazily where it is needed`,
          );
      }
    }
  }

  const css = files.filter((f) => f.endsWith('.css'));
  const cssGz = css.reduce((s, f) => s + gz(f), 0);
  lines.push(
    `CSS: ${fmt(cssGz)} gzipped of ${fmt(BUDGET.css)} (${css.length} file(s), all counted)`,
  );
  if (cssGz > BUDGET.css)
    problems.push(
      `CSS is ${fmt(cssGz)} gzipped, over the ${fmt(BUDGET.css)} budget by ${fmt(cssGz - BUDGET.css)}`,
    );

  const woff2 = files.filter((f) => f.endsWith('.woff2'));
  const woff2Bytes = woff2.reduce((s, f) => s + read(f).length, 0);
  lines.push(
    `Fonts: ${woff2.length} woff2 file(s), ${fmt(woff2Bytes)} (at most ${BUDGET.woff2Files})`,
  );
  if (woff2.length > BUDGET.woff2Files)
    problems.push(
      `${woff2.length} woff2 files, over the limit of ${BUDGET.woff2Files}: import latin-only font CSS (ADR-010)`,
    );
  const nonLatin = woff2.filter((f) => !/-latin-\d/.test(f));
  if (nonLatin.length) problems.push(`non-latin font subsets in dist: ${nonLatin.join(', ')}`);

  // ADR-010 / #93: Source Sans 3 400 and 600 are preloaded from index.html, and every preload must
  // point at a file the build emitted (a /node_modules/ path that Vite did not rewrite would 404).
  const preloads = [...html.matchAll(/<link\b[^>]*>/g)]
    .map((m) => m[0])
    .filter((tag) => /\brel="preload"/.test(tag) && /\bas="font"/.test(tag))
    .map((tag) => (tag.match(/\bhref="([^"]*)"/) ?? [])[1] ?? '');
  for (const href of preloads) {
    const file = href.startsWith('/assets/') ? href.slice('/assets/'.length) : null;
    if (!file || !files.includes(file))
      problems.push(`index.html preloads a font that is not in dist/assets: ${href}`);
  }
  for (const weight of PRELOADED_FONTS)
    if (!preloads.some((href) => href.includes(`/${weight}-normal-`)))
      problems.push(`index.html does not preload ${weight} (ADR-010)`);

  return { rows, lines, problems };
}

function main() {
  const dist = resolve(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url)));
  const { rows, lines, problems } = checkBudget(dist);
  if (rows.length) console.table(rows);
  for (const line of lines) console.log(line);
  if (problems.length) {
    console.error(
      `Performance budget failed (bytes of the production build; see docs/07-operations/performance-budget.md):\n- ${problems.join('\n- ')}`,
    );
    process.exit(1);
  }
  console.log('Performance budget met.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
