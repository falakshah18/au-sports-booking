import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests (#91): a real browser against the Docker Compose stack
 * (`pnpm e2e:up`, which also moves the stack's clock back to at most noon IST).
 * One worker: every spec shares one database (global-setup.ts refuses more).
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:8080';

const studentSpecs = /student-.*\.spec\.ts/;
const staffSpecs = /staff-.*\.spec\.ts|super-admin-.*\.spec\.ts/;
// Pages every visitor reaches (/login, the GSI script check, the install popup): desktop and the
// student phone. install-popup.spec.ts also runs without the stack: `pnpm e2e:mocks`.
const sharedSpecs = /sign-in-.*\.spec\.ts|a11y\.spec\.ts|install-.*\.spec\.ts/;
// The service worker (ADR-015) is tested in its own spec; every other spec runs without one.
const pwaSpec = /pwa-.*\.spec\.ts/;
// "Ahmedabad University", never "AU" (owner, 22 Dec 2026): every route, on a desktop and a phone.
const namingSpec = /university-name\.spec\.ts/;
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 768 } };

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts', // e2e/*.test.ts are vitest unit tests of the helpers
  outputDir: './e2e/test-results',
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: 'e2e/report', open: 'never' }]]
    : [['list']],
  use: {
    baseURL,
    // A worker would answer requests before `page.route` sees them; pwa-service-worker.spec.ts
    // turns them back on.
    serviceWorkers: 'block',
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop-chromium',
      testMatch: [sharedSpecs, studentSpecs, staffSpecs, pwaSpec, namingSpec],
      use: desktop,
    },
    {
      name: 'mobile-webkit',
      testMatch: [sharedSpecs, studentSpecs],
      use: { ...devices['iPhone 13'] },
    },
    // Staff specs on a phone; a11y.spec.ts scans every route for every role, so it runs here too.
    {
      name: 'mobile-chromium',
      testMatch: [staffSpecs, /a11y\.spec\.ts/, namingSpec],
      use: { ...devices['Pixel 7'] },
    },
  ],
});
