import { defineConfig, devices } from '@playwright/test';

/**
 * `pnpm e2e:mocks`: specs that need no Docker stack, against `pnpm dev:mocks` (the MSW mock
 * backend, mock personas). CI runs it in the Frontend workflow ("Playwright, mock backend", one
 * job per project). Every spec written for the mock backend is matched here; a new one must be too
 * (a spec matched by no project never runs; e2e/mocksConfig.test.ts checks):
 * - install-*: the install card on an Android phone (Chromium) and an iPhone (WebKit).
 * - history-*: History's table at tablet widths, Book a court after History, a session that ends.
 * - layout-*: 200% text on 393 and 320 px phones, the staff phone bar and History's column names
 *   (also 900 and 1280 px), the room pages keep under toasts (the desktop sign-in page from 1024
 *   to 1600 px, with classic scrollbars in a desktop Chrome the spec launches itself).
 * - credit-*: the credit line at the end of every page — only the name is the link, and the line
 *   keeps the bottom of a window taller than the page (a phone in Chromium and WebKit, a desktop).
 * - super-admin-native-fields: the browser's own date and time fields; 200% text in WebKit (iPhone
 *   Safari draws them widest), the focus ring on every part in desktop Chromium (a keyboard check:
 *   it skips phone projects).
 * Starts the dev server itself unless one is already at E2E_BASE_URL (default port 5173).
 *
 * Optional, for machines whose Playwright browsers are a different build than this Playwright
 * wants: E2E_CHROMIUM_CHANNEL=chrome (the installed Chrome) and E2E_WEBKIT_PATH=<Playwright.exe>.
 * E2E_SHOTS_DIR=<folder> saves screenshots of the popup.
 */
process.env.E2E_MOCKS = '1';
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const chromiumChannel = process.env.E2E_CHROMIUM_CHANNEL;
const webkitPath = process.env.E2E_WEBKIT_PATH;

/** Phone specs: an Android phone and an iPhone. */
export const PHONE_SPECS = /(install|history|layout)-.*\.spec\.ts/;
/** The native-fields spec: WebKit for its 200% text check, desktop Chromium for its focus ring. */
export const NATIVE_FIELDS_SPEC = /super-admin-native-fields\.spec\.ts/;
/** The credit line: a phone (Chromium and WebKit) and a desktop, since each shell has a footer. */
export const CREDIT_SPEC = /credit-.*\.spec\.ts/;

const chromium = chromiumChannel ? { channel: chromiumChannel } : {};

export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e/test-results',
  workers: 1,
  fullyParallel: false,
  // As in playwright.config.ts: one retry in CI (a busy runner), none locally.
  retries: process.env.CI ? 1 : 0,
  // The dev server compiles each module on first request: the first page can take a while.
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: 'e2e/report/mocks', open: 'never' }]]
    : [['list']],
  use: {
    baseURL,
    // The mock backend IS a service worker (MSW): it must be allowed here.
    serviceWorkers: 'allow',
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'android-chromium',
      testMatch: [PHONE_SPECS, CREDIT_SPEC],
      use: {
        ...devices['Pixel 7'],
        viewport: { width: 390, height: 844 },
        ...chromium,
      },
    },
    {
      name: 'iphone-webkit',
      testMatch: [PHONE_SPECS, NATIVE_FIELDS_SPEC, CREDIT_SPEC],
      use: {
        ...devices['iPhone 16'],
        ...(webkitPath ? { launchOptions: { executablePath: webkitPath } } : {}),
      },
    },
    {
      name: 'desktop-chromium',
      testMatch: [NATIVE_FIELDS_SPEC, CREDIT_SPEC],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 768 }, ...chromium },
    },
  ],
  webServer: {
    command: 'pnpm dev:mocks',
    url: baseURL,
    reuseExistingServer: true,
    timeout: 240_000,
  },
});
