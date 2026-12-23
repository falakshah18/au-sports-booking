import { defineConfig, devices } from '@playwright/test';

/**
 * `pnpm e2e:mocks`: specs that need no Docker stack, against `pnpm dev:mocks` (the MSW mock
 * backend, mock personas). Today: the install popup on an Android phone (Chromium) and an iPhone
 * (WebKit), and the History table's wrapping at tablet widths (review of #354). Starts the dev
 * server itself unless one is already on port 5173.
 *
 * Optional, for machines whose Playwright browsers are a different build than this Playwright
 * wants: E2E_CHROMIUM_CHANNEL=chrome (the installed Chrome) and E2E_WEBKIT_PATH=<Playwright.exe>.
 * E2E_SHOTS_DIR=<folder> saves screenshots of the popup.
 */
process.env.E2E_MOCKS = '1';
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const chromiumChannel = process.env.E2E_CHROMIUM_CHANNEL;
const webkitPath = process.env.E2E_WEBKIT_PATH;

export default defineConfig({
  testDir: './e2e',
  testMatch: /(install|history)-.*\.spec\.ts/,
  outputDir: './e2e/test-results',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // The dev server compiles each module on first request: the first page can take a while.
  timeout: 180_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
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
      use: {
        ...devices['Pixel 7'],
        viewport: { width: 390, height: 844 },
        ...(chromiumChannel ? { channel: chromiumChannel } : {}),
      },
    },
    {
      name: 'iphone-webkit',
      use: {
        ...devices['iPhone 16'],
        ...(webkitPath ? { launchOptions: { executablePath: webkitPath } } : {}),
      },
    },
  ],
  webServer: {
    command: 'pnpm dev:mocks',
    url: baseURL,
    reuseExistingServer: true,
    timeout: 240_000,
  },
});
