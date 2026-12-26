import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  defineConfig,
  devices,
  type PlaywrightTestOptions,
  type PlaywrightWorkerOptions,
  type Project,
} from '@playwright/test';
import { LIVE_URL, REPORT_DIR } from './e2e-live/support/live.ts';

/**
 * Read-only checks of the DEPLOYED site (Firebase Hosting + Cloud Run), signed out, across desktop
 * browsers and emulated phones and tablets. Nothing here signs in or submits a form; the only POSTs
 * are the deliberate unauthenticated CSRF probes in e2e-live/api-headers.spec.ts.
 *
 *   LIVE_URL=https://sportsbooking-ahduni.web.app npx playwright test -c playwright.live.config.ts
 *
 * Load on production: a full run (every project) sends about 940 requests to the site, all but
 * about 30 of them GETs of static files from Firebase Hosting, and well under 100 to the API.
 * Keep it at about 1,000 or fewer: the 25 Dec 2026 run made about 8,000, because every test opened
 * a fresh browser context (a cold cache: about 15 requests a page) and every Firefox and WebKit
 * context installed the service worker and precached the app (more requests Playwright cannot
 * see). So:
 *   - service workers are blocked everywhere except pwa.spec.ts (and install.spec.ts's own Chrome
 *     profile), see support/live.ts;
 *   - every device project loads each public page once, in one visit (pages.spec.ts): the first
 *     page fetches the app, the others come from the browser's cache;
 *   - the rest (routes, PWA, install, keyboard) runs on one project per engine, and each of its
 *     tests is one visit.
 * Requests to the site per full run, as measured on 25 Dec 2026 against a local copy of the build
 * served with Firebase's cache headers (every request counted by the server, the worker's own
 * included):
 *   http project (api-headers.spec.ts, the 25 Dec live count)  about  70
 *   pages.spec.ts, 14 device projects x 24-28 (without Edge,
 *     13 projects, about 340)                                  about 365
 *   routes.spec.ts, 3 projects x 105 (each deep link also
 *     fetches its page's code before it is sent to sign-in)    about 315
 *   pwa.spec.ts (worker allowed: Chrome 42, Safari 33,
 *     Firefox about 33)                                        about 110
 *   install.spec.ts (Chrome profile about 40, iOS meta 14)     about  55
 *   a11y.spec.ts keyboard, 2 projects x 12                     about  25
 *   self-check (local pages only)                                     0
 *                                                              about 940
 * A new spec or project adds to this: count it here and in docs/04-engineering/testing-strategy.md.
 * One project at a time is cheaper still: desktop-chrome runs the most, about 230; most about 26.
 *
 * Env:
 *   LIVE_URL         site under test (default: the production web.app host)
 *   LIVE_REPORT_DIR  where screenshots, axe JSON, layout JSON and the HTML report go
 *                    (default: e2e-live/results, git-ignored)
 *   LIVE_PROJECTS    not read here; use Playwright's own --project=<name> to pick devices
 *   LIVE_CHROMIUM_CHANNEL, LIVE_WEBKIT_PATH
 *                    optional, for machines whose Playwright browsers are a different build than
 *                    this Playwright wants (as in playwright.mocks.config.ts): `chrome` runs the
 *                    Chromium projects in the installed Chrome; a Playwright.exe path runs the
 *                    WebKit projects in that build
 *
 * Emulation is not a real device: WebKit stands in for every iPhone/iPad browser, Chromium for
 * Chrome/Samsung Internet/Edge on Android. Service workers and offline mode are observed only in
 * Chromium (Playwright limitation); the PWA spec records that as a skip with the reason.
 *
 * `--project=self-check` checks the suite's own helpers against local pages, offline: it sends
 * nothing to any site.
 */

/** A branded browser channel only if it is installed (Playwright errors out otherwise). */
function installed(paths: string[]): boolean {
  return paths.some((p) => existsSync(p));
}
const programFiles = [
  process.env['ProgramFiles'],
  process.env['ProgramFiles(x86)'],
  process.env.LOCALAPPDATA,
].filter((p): p is string => Boolean(p));
const hasChrome =
  installed(programFiles.map((p) => join(p, 'Google', 'Chrome', 'Application', 'chrome.exe'))) ||
  installed(['/Applications/Google Chrome.app', '/opt/google/chrome/chrome']);
const hasEdge =
  installed(programFiles.map((p) => join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))) ||
  installed(['/Applications/Microsoft Edge.app', '/opt/microsoft/msedge/msedge']);

/**
 * Which specs each device project runs. Every device: the public pages, once each, with the layout,
 * axe and install-card checks (pages.spec.ts). One project per engine (and the iPhone, where the
 * install card shows by itself) also runs the rest, which does not change with the screen.
 */
const MORE_SPECS: Record<string, string[]> = {
  'desktop-chrome': ['a11y', 'routes', 'pwa', 'install'],
  'desktop-firefox': ['a11y', 'routes', 'pwa'],
  'desktop-safari': ['pwa'],
  'iphone-15-pro': ['routes', 'install'],
};
const specsFor = (project: string) =>
  new RegExp(`(^|[\\\\/])(${['pages', ...(MORE_SPECS[project] ?? [])].join('|')})\\.spec\\.ts$`);

type DeviceUse = Partial<PlaywrightTestOptions & PlaywrightWorkerOptions>;

/** LIVE_CHROMIUM_CHANNEL and LIVE_WEBKIT_PATH (see the header). */
function withLocalBrowsers(use: DeviceUse): DeviceUse {
  const channel = process.env.LIVE_CHROMIUM_CHANNEL;
  const webkit = process.env.LIVE_WEBKIT_PATH;
  // Device descriptors name their engine in defaultBrowserType.
  const engine = use.browserName ?? use.defaultBrowserType;
  if (engine === 'chromium' && channel && !use.channel) return { ...use, channel };
  if (engine === 'webkit' && webkit) return { ...use, launchOptions: { executablePath: webkit } };
  return use;
}

const deviceProjects: Project[] = (
  [
    {
      name: 'desktop-chrome',
      // The owner's browser: real Google Chrome when installed, else Playwright's Chromium.
      use: { ...devices['Desktop Chrome'], ...(hasChrome ? { channel: 'chrome' } : {}) },
    },
    {
      name: 'desktop-chrome-fhd',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 } },
    },
    { name: 'desktop-firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'desktop-safari', use: { ...devices['Desktop Safari'] } },
    ...(hasEdge
      ? [{ name: 'desktop-edge', use: { ...devices['Desktop Edge'], channel: 'msedge' } }]
      : []),
    { name: 'iphone-se', use: { ...devices['iPhone SE (3rd gen)'] } },
    { name: 'iphone-15-pro', use: { ...devices['iPhone 15 Pro'] } },
    // Phones held sideways (LB-1, 25 Dec 2026: the install card covered the Google button there).
    { name: 'iphone-15-pro-landscape', use: { ...devices['iPhone 15 Pro landscape'] } },
    { name: 'ipad-pro-11', use: { ...devices['iPad Pro 11'] } },
    { name: 'pixel-7', use: { ...devices['Pixel 7'] } },
    { name: 'pixel-7-landscape', use: { ...devices['Pixel 7 landscape'] } },
    // The narrowest phone still sold (320 CSS px) and the most common Indian phone width (360).
    { name: 'galaxy-s9plus-320', use: { ...devices['Galaxy S9+'] } },
    { name: 'android-360', use: { ...devices['Galaxy S24'] } },
    { name: 'galaxy-tab-s9', use: { ...devices['Galaxy Tab S9'] } },
  ] as { name: string; use: DeviceUse }[]
).map((project) => ({
  ...project,
  use: withLocalBrowsers(project.use),
  testMatch: specsFor(project.name),
}));

export default defineConfig({
  testDir: './e2e-live',
  outputDir: join(REPORT_DIR, 'test-results'),
  // Every test opens its own context, so parallel workers do not share a cache or a worker.
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  // One retry absorbs a slow CDN edge or Google's sign-in script; a real defect fails twice. (A
  // retry repeats the test's requests: a full run with every test retried once is about 1,900.)
  retries: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['json', { outputFile: join(REPORT_DIR, 'results.json') }],
    ['html', { outputFolder: join(REPORT_DIR, 'html-report'), open: 'never' }],
  ],
  use: {
    baseURL: LIVE_URL,
    // Blocked: see the load note above. pwa.spec.ts allows them for itself.
    serviceWorkers: 'block',
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ignoreHTTPSErrors: false,
  },
  projects: [
    // Headers, caching and API probes: plain HTTP, one run is enough.
    { name: 'http', testMatch: /api-headers\.spec\.ts/ },
    ...deviceProjects,
    // The suite's own helpers against local pages (no requests leave the machine).
    {
      name: 'self-check',
      testMatch: /self-check\.spec\.ts/,
      retries: 0,
      use: { ...devices['Desktop Chrome'], ...(hasChrome ? { channel: 'chrome' } : {}) },
    },
  ],
});
