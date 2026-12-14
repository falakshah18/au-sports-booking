// CI guard: performance budget (issue #93). Run after `pnpm build`.
// Measures gzip size of the JS a first visit downloads per route (entry + modulepreloads + route
// chunk + their static imports), total CSS, and the woff2 count. Prints a table (with brotli for
// information) and fails when a budget is exceeded or a "loaded only where needed" library leaks
// into an initial chunk.
// shortcut: route chunks are found by file name (<Page>-<hash>.js) and static imports by regex on
// the minified output; if the bundler's output shape changes, update ROUTES/IMPORT_RE.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';

const KB = 1000; // the issue's "KB"; bundlers and size-limit report decimal kilobytes
export const BUDGET = {
  routes: { '/login': 200 * KB, '/book': 200 * KB, '/admin': 250 * KB },
  css: 35 * KB,
  woff2Files: 5,
};
// Route -> chunk file prefix (and chunks the route loads right after first render).
const ROUTES = {
  '/login': { page: 'LoginPage', extra: ['GoogleSignInButton'] },
  '/book': { page: 'BookPage', extra: [] },
  '/admin': { page: 'StaffHomePage', extra: [] },
};
// Must never be in a first-visit graph of any route (loaded lazily on the screen that needs them).
const LAZY_ONLY = ['heic2any', 'browser-image-compression', 'recharts', 'mockServiceWorker', 'msw'];
const IMPORT_RE = /(?:from|import)\s*"(\.\/[^"]+\.js)"/g; // static only: `import(` has a paren

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const assets = join(dist, 'assets');
if (!existsSync(assets)) {
  console.error('dist/ not found: run `pnpm build` first.');
  process.exit(1);
}
const files = readdirSync(assets);
const read = (f) => readFileSync(join(assets, f));
const gz = (f) => gzipSync(read(f), { level: 9 }).length;
const br = (f) => brotliCompressSync(read(f)).length;
const fmt = (n) => `${(n / KB).toFixed(1)} KB`;

const html = readFileSync(join(dist, 'index.html'), 'utf8');
const base = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.js)"/g)].map((m) => m[1]);
const named = (prefix) => files.find((f) => f.startsWith(`${prefix}-`) && f.endsWith('.js'));

function graph(roots) {
  const seen = new Set();
  const visit = (f) => {
    if (seen.has(f) || !files.includes(f)) return;
    seen.add(f);
    for (const m of read(f).toString('utf8').matchAll(IMPORT_RE)) visit(m[1].slice(2));
  };
  roots.forEach(visit);
  return [...seen];
}

const problems = [];
const rows = [];
for (const [route, { page, extra }] of Object.entries(ROUTES)) {
  const roots = [...base, named(page), ...extra.map(named)];
  if (roots.some((r) => !r)) {
    problems.push(`${route}: could not find the chunk for ${page}; update ROUTES`);
    continue;
  }
  const chunks = graph(roots);
  const gzip = chunks.reduce((s, f) => s + gz(f), 0);
  const brotli = chunks.reduce((s, f) => s + br(f), 0);
  rows.push({
    route,
    chunks: chunks.length,
    gzip: fmt(gzip),
    brotli: fmt(brotli),
    budget: fmt(BUDGET.routes[route]),
  });
  if (gzip > BUDGET.routes[route])
    problems.push(`${route}: ${fmt(gzip)} gzipped JS exceeds ${fmt(BUDGET.routes[route])}`);
  for (const f of chunks)
    for (const name of LAZY_ONLY)
      if (f.toLowerCase().startsWith(name)) problems.push(`${route}: ${f} is in the first load`);
}
console.table(rows);

const css = files.filter((f) => f.endsWith('.css'));
const cssGz = css.reduce((s, f) => s + gz(f), 0);
console.log(`CSS: ${fmt(cssGz)} gzipped of ${fmt(BUDGET.css)} (${css.length} file(s))`);
if (cssGz > BUDGET.css) problems.push(`CSS ${fmt(cssGz)} exceeds ${fmt(BUDGET.css)}`);

const woff2 = files.filter((f) => f.endsWith('.woff2'));
console.log(
  `Fonts: ${woff2.length} woff2 file(s), ${fmt(woff2.reduce((s, f) => s + read(f).length, 0))} (max ${BUDGET.woff2Files})`,
);
if (woff2.length > BUDGET.woff2Files)
  problems.push(
    `${woff2.length} woff2 files exceed ${BUDGET.woff2Files}: import latin-only font CSS`,
  );
const nonLatin = woff2.filter((f) => !/-latin-\d/.test(f));
if (nonLatin.length) problems.push(`non-latin font subsets in dist: ${nonLatin.join(', ')}`);

if (problems.length) {
  console.error(`Performance budget failed:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('Performance budget met.');
