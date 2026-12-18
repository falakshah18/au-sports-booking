import { afterEach, describe, expect, it, vi } from 'vitest';

/** `env` is computed once at import, so each case re-imports it with stubbed variables. */
async function loadEnv(vars: Record<string, string | boolean | undefined>) {
  vi.resetModules();
  for (const [key, value] of Object.entries(vars)) vi.stubEnv(key, value as string);
  return (await import('./env')).env;
}

describe('env', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('in development, VITE_USE_MOCKS=true serves the listed areas', async () => {
    const env = await loadEnv({ DEV: true, VITE_USE_MOCKS: 'true', VITE_MOCK_AREAS: 'staffSetup' });
    expect(env.useMocks).toBe(true);
    expect(env.mockAreas).toEqual(['staffSetup']);
  });

  it('VITE_USE_MOCKS other than "true" means no mocks whatever VITE_MOCK_AREAS says', async () => {
    for (const flag of ['false', 'TRUE', '1', '']) {
      const env = await loadEnv({ DEV: true, VITE_USE_MOCKS: flag, VITE_MOCK_AREAS: 'auth' });
      expect(env.useMocks).toBe(false);
      expect(env.mockAreas).toEqual([]);
    }
  });

  it('a production build never mocks, even with VITE_USE_MOCKS=true in .env.local', async () => {
    const env = await loadEnv({ DEV: false, VITE_USE_MOCKS: 'true', VITE_MOCK_AREAS: 'auth' });
    expect(env.useMocks).toBe(false);
    expect(env.mockAreas).toEqual([]);
  });

  it('VITE_PRIVACY_CONTACT_EMAIL: a plain address is kept, trimmed (#103)', async () => {
    for (const [value, expected] of [
      ['privacy-office@ahduni.edu.in', 'privacy-office@ahduni.edu.in'],
      ['  first.last+dpo@Mail.AhdUni.edu.in \n', 'first.last+dpo@Mail.AhdUni.edu.in'],
      [`${'a'.repeat(64)}@ahduni.edu.in`, `${'a'.repeat(64)}@ahduni.edu.in`],
      ['', ''],
      ['   ', ''],
    ] as const) {
      const env = await loadEnv({ VITE_PRIVACY_CONTACT_EMAIL: value });
      expect(env.privacyContactEmail).toBe(expected);
    }
    expect((await loadEnv({ VITE_PRIVACY_CONTACT_EMAIL: undefined })).privacyContactEmail).toBe('');
  });

  it('VITE_PRIVACY_CONTACT_EMAIL: anything but one plain address counts as unset (#103)', async () => {
    // Each would become part of a public mailto: link: extra headers or recipients, markup,
    // another scheme, lookalike letters, or an address mail servers refuse.
    for (const value of [
      'grievance?cc=attacker@evil.example.org',
      'grievance&body=hi@ahduni.edu.in',
      'grievance%0Abcc%3Aevil@ahduni.edu.in',
      'grievance#x@ahduni.edu.in',
      'a@ahduni.edu.in?subject=x',
      'a@ahduni.edu.in,b@ahduni.edu.in',
      'a@ahduni.edu.in b@ahduni.edu.in',
      'Privacy Office <privacy@ahduni.edu.in>',
      '"quoted"@ahduni.edu.in',
      '<script>alert(1)</script>@ahduni.edu.in',
      'javascript:alert(1)@ahduni.edu.in',
      'mailto:privacy@ahduni.edu.in',
      'priv\u202eacy@ahduni.edu.in',
      'privacy@ahduni\u200b.edu.in',
      'privacy@\u0430hduni.edu.in',
      'not-an-email',
      '@ahduni.edu.in',
      'privacy@ahduni',
      'privacy@ahduni..edu.in',
      'privacy@-ahduni.edu.in',
      '.privacy@ahduni.edu.in',
      `${'a'.repeat(65)}@ahduni.edu.in`,
      `a@${`${'b'.repeat(60)}.`.repeat(5)}in`,
    ]) {
      const env = await loadEnv({ VITE_PRIVACY_CONTACT_EMAIL: value });
      expect(env.privacyContactEmail, value).toBe('');
    }
  });

  it('trims trailing slashes from VITE_API_BASE_URL', async () => {
    const env = await loadEnv({ VITE_API_BASE_URL: 'http://localhost:8000/api/v1///' });
    expect(env.apiBaseUrl).toBe('http://localhost:8000/api/v1');
  });
});

describe('the committed env files', () => {
  // The app tsconfig has no Node types; the one function used is typed here.
  const read = async (name: string) => {
    // @ts-expect-error -- `node:fs` has no types in the app tsconfig
    const fs = (await import('node:fs')) as { readFileSync(path: string, e: 'utf8'): string };
    const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
    const line = fs
      .readFileSync(`${cwd}/${name}`, 'utf8')
      .split('\n')
      .find((l) => l.startsWith('VITE_MOCK_AREAS='));
    return (line ?? '').slice('VITE_MOCK_AREAS='.length).trim().split(',').filter(Boolean);
  };

  it('`pnpm dev` uses the real GET /admin/analytics (#73); only .env.mocks mocks it', async () => {
    expect(await read('.env.development')).not.toContain('staffAnalytics');
    expect(await read('.env.example')).not.toContain('staffAnalytics');
    expect(await read('.env.mocks')).toContain('staffAnalytics');
  });
});
