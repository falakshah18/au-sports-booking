import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, devices, type Project } from '@playwright/test';
import { LIVE_URL, REPORT_DIR } from './e2e-live/support/live.ts';

/**
 * Read-only checks of the DEPLOYED site (Firebase Hosting + Cloud Run), signed out, across desktop
 * browsers and emulated phones and tablets. Nothing here signs in, submits a form or sends more
 * than a few requests per page; the only POSTs are the deliberate unauthenticated CSRF probes in
 * e2e-live/api-headers.spec.ts.
 *
 *   LIVE_URL=https://sportsbooking-ahduni.web.app npx playwright test -c playwright.live.config.ts
 *
 * Env:
 *   LIVE_URL         site under test (default: the production web.app host)
 *   LIVE_REPORT_DIR  where screenshots, axe JSON, layout JSON and the HTML report go
 *                    (default: e2e-live/results, git-ignored)
 *   LIVE_PROJECTS    not read here; use Playwright's own --project=<name> to pick devices
 *
 * Emulation is not a real device: WebKit stands in for every iPhone/iPad browser, Chromium for
 * Chrome/Samsung Internet/Edge on Android. Service workers and offline mode are observed only in
 * Chromium (Playwright limitation); the PWA spec records that as a skip with the reason.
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

/** Layout, a11y, PWA, routes and install specs run on every device project. */
const browserSpecs = /(pages|a11y|pwa|routes|install)\.spec\.ts/;

const deviceProjects: Project[] = [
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
  { name: 'iphone-15-pro-landscape', use: { ...devices['iPhone 15 Pro landscape'] } },
  { name: 'ipad-pro-11', use: { ...devices['iPad Pro 11'] } },
  { name: 'pixel-7', use: { ...devices['Pixel 7'] } },
  // The narrowest phone still sold (320 CSS px) and the most common Indian phone width (360).
  { name: 'galaxy-s9plus-320', use: { ...devices['Galaxy S9+'] } },
  { name: 'android-360', use: { ...devices['Galaxy S24'] } },
  { name: 'galaxy-tab-s9', use: { ...devices['Galaxy Tab S9'] } },
].map((project) => ({ ...project, testMatch: browserSpecs }));

export default defineConfig({
  testDir: './e2e-live',
  outputDir: join(REPORT_DIR, 'test-results'),
  // Every test opens its own context, so parallel workers do not share a service worker.
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  // One retry absorbs a slow CDN edge or Google's sign-in script; a real defect fails twice.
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
    serviceWorkers: 'allow',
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
  ],
});
