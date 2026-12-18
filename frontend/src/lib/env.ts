/** Mock areas (see frontend/README.md): each one is a group of API paths served by MSW. */
export const MOCK_AREAS = [
  'auth',
  'onboarding',
  'booking',
  'myBookings',
  'staffToday',
  'idChecks',
  'idCheckTools',
  'staffSetup',
  'staffReports',
  'staffAnalytics',
] as const;
export type MockArea = (typeof MOCK_AREAS)[number];

/**
 * Parse `VITE_MOCK_AREAS`. Unset = every area (so `VITE_USE_MOCKS=true` alone behaves as before);
 * an empty string = no areas (MSW does not start). Unknown names are ignored.
 */
export function parseMockAreas(raw: string | undefined): readonly MockArea[] {
  if (raw === undefined) return MOCK_AREAS;
  const wanted = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return MOCK_AREAS.filter((area) => wanted.includes(area));
}

// Same rule as the API's PRIVACY_CONTACT_EMAIL check (backend/app/core/config.py): one plain ASCII
// local@domain, nothing a mail client would read as more headers or recipients in a mailto: link.
const PLAIN_MAIL_ADDRESS =
  /^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

/**
 * The grievance contact for /privacy (#103): the trimmed address, or `''` when unset or not one
 * plain address (at most 254 characters, 64 before the @), so the page shows its "not configured"
 * gap instead of a broken or hostile link.
 */
export function parsePlainEmail(raw: string | undefined): string {
  const value = (raw ?? '').trim();
  const local = value.split('@')[0] ?? '';
  return PLAIN_MAIL_ADDRESS.test(value) && value.length <= 254 && local.length <= 64 ? value : '';
}

// Dev server only, like main.tsx: a production build never mocks, even if VITE_USE_MOCKS=true leaks in
// from .env / .env.local (which Vite also loads for `vite build`).
const mockAreas =
  import.meta.env.DEV && import.meta.env.VITE_USE_MOCKS === 'true'
    ? parseMockAreas(import.meta.env.VITE_MOCK_AREAS)
    : [];

/** Typed access to build-time environment variables. */
export const env = {
  /** Base of the versioned API, default `/api/v1` (api-design.md). */
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL ?? '/api/v1').replace(/\/+$/, ''),
  /** Dev server only: `VITE_USE_MOCKS=true` and at least one area listed in `VITE_MOCK_AREAS`. */
  useMocks: mockAreas.length > 0,
  /** Areas served by MSW; every other `/api/v1/*` request goes to the real backend. */
  mockAreas: mockAreas,
  /** True when the `auth` area is mocked: /login then offers the mock sign-in, not Google. */
  authMocked: mockAreas.includes('auth'),
  /** Google OAuth client ID (same value as the backend's GOOGLE_CLIENT_ID). Empty when unset. */
  googleClientId: (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim(),
  /** Grievance contact for the privacy notice (#103). Empty when unset or not one plain address. */
  privacyContactEmail: parsePlainEmail(import.meta.env.VITE_PRIVACY_CONTACT_EMAIL),
  /** Dev server only: `VITE_DEV_LOGIN=true` shows the developer sign-in (needs the API's AUTH_TEST_MODE). */
  devLogin: import.meta.env.DEV && import.meta.env.VITE_DEV_LOGIN === 'true',
  isDev: import.meta.env.DEV,
} as const;
