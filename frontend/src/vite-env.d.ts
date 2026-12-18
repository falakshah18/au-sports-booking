/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base of the versioned API, e.g. `/api/v1` (default). The client calls `${VITE_API_BASE_URL}/me`. */
  readonly VITE_API_BASE_URL?: string;
  /** `'true'` starts the MSW mock backend in the browser. */
  readonly VITE_USE_MOCKS?: string;
  /** Comma-separated mock areas (auth, onboarding, booking, myBookings, staffToday, idChecks, idCheckTools, staffSetup, staffReports, staffAnalytics). */
  readonly VITE_MOCK_AREAS?: string;
  /** Google OAuth client ID for sign-in (same value as the backend's GOOGLE_CLIENT_ID). */
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  /** Grievance contact address shown on /privacy (#103). Empty shows "contact not configured". */
  readonly VITE_PRIVACY_CONTACT_EMAIL?: string;
  /** `'true'` (dev server only) shows the developer sign-in on /login; the API needs AUTH_TEST_MODE. */
  readonly VITE_DEV_LOGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
