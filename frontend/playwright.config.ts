import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests (#91): a real browser against the Docker Compose stack
 * (`docker compose -f docker-compose.yml -f docker-compose.e2e.yml up -d --build --wait`).
 * One worker: every spec shares one database.
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:8080';

const studentSpecs = /student-.*\.spec\.ts/;
const staffSpecs = /staff-.*\.spec\.ts|super-admin-.*\.spec\.ts/;
const desktop = { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 768 } };

export default defineConfig({
  testDir: './e2e',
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
    timezoneId: 'Asia/Kolkata',
    locale: 'en-IN',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop-chromium', testMatch: [studentSpecs, staffSpecs], use: desktop },
    {
      name: 'mobile-webkit',
      testMatch: studentSpecs,
      use: { ...devices['iPhone 13'] },
    },
    { name: 'mobile-chromium', testMatch: staffSpecs, use: { ...devices['Pixel 7'] } },
  ],
});
