/** Typed access to build-time environment variables. */
export const env = {
  /** Base of the versioned API, default `/api/v1` (api-design.md). */
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL ?? '/api/v1').replace(/\/+$/, ''),
  useMocks: import.meta.env.VITE_USE_MOCKS === 'true',
  isDev: import.meta.env.DEV,
} as const;
