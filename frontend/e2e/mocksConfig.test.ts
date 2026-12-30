import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import config from '../playwright.mocks.config.ts';

/*
 * QA 25 Dec 2026: the mocks config matched only install-* and history-* specs, so specs written
 * for the mock backend since (layout-text-zoom, layout-toast-room, super-admin-native-fields) were
 * matched by no project and never ran, and no CI job ran the mocks config at all. This keeps every
 * spec written for the mock backend matched, in the browsers it needs, and the CI job in place.
 */
// Run from frontend/ (pnpm test). import.meta.url is not a file URL under jsdom.
const E2E_DIR = `${process.cwd()}/e2e`;
const specs = readdirSync(E2E_DIR).filter((name) => name.endsWith('.spec.ts'));
const source = (name: string) => readFileSync(`${E2E_DIR}/${name}`, 'utf8');

/** Written for the mock backend: reads E2E_MOCKS, or says it runs with `pnpm e2e:mocks`. */
const forMocks = specs.filter((name) => /E2E_MOCKS|pnpm e2e:mocks/.test(source(name)));

function projectsMatching(name: string) {
  return (config.projects ?? [])
    .filter((project) => {
      const match = project.testMatch ?? config.testMatch;
      const patterns = Array.isArray(match) ? match : [match];
      return patterns.some((pattern) =>
        pattern instanceof RegExp ? pattern.test(name) : pattern === name,
      );
    })
    .map((project) => ({
      name: project.name ?? '',
      // A device preset names its browser as defaultBrowserType.
      browser: project.use?.browserName ?? project.use?.defaultBrowserType,
      mobile: project.use?.isMobile === true,
    }));
}

describe('playwright.mocks.config.ts', () => {
  it('finds the specs written for the mock backend', () => {
    for (const name of [
      'install-popup.spec.ts',
      'install-keep-clear.spec.ts',
      'history-table-wrap.spec.ts',
      'layout-text-zoom.spec.ts',
      'layout-toast-room.spec.ts',
      'super-admin-native-fields.spec.ts',
      'credit-line.spec.ts',
    ]) {
      expect(forMocks).toContain(name);
    }
  });

  it.each(forMocks)('runs %s in at least one project', (name) => {
    expect(projectsMatching(name)).not.toEqual([]);
  });

  it.each(forMocks.filter((name) => /browserName !== 'webkit'/.test(source(name))))(
    'runs the WebKit-only %s in WebKit',
    (name) => {
      expect(projectsMatching(name).map((p) => p.browser)).toContain('webkit');
    },
  );

  it('runs 200% text and the native fields in WebKit, and the fields’ focus ring on a desktop', () => {
    for (const name of ['layout-text-zoom.spec.ts', 'super-admin-native-fields.spec.ts']) {
      expect(projectsMatching(name).map((p) => p.browser)).toContain('webkit');
    }
    // The focus-ring check skips phone projects (keyboard focus is a desktop check).
    const desktopChromium = projectsMatching('super-admin-native-fields.spec.ts').filter(
      (p) => p.browser === 'chromium' && !p.mobile,
    );
    expect(desktopChromium).not.toEqual([]);
  });

  it('never matches the Docker-stack specs (they sign in through the real API)', () => {
    for (const name of specs.filter((n) => !forMocks.includes(n))) {
      expect(projectsMatching(name), name).toEqual([]);
    }
  });
});

describe('CI', () => {
  const workflow = readFileSync(`${process.cwd()}/../.github/workflows/frontend.yml`, 'utf8');

  it('the Frontend workflow runs the mocks config, one job per project', () => {
    expect(workflow).toMatch(/^\s+run: pnpm e2e:mocks --project="\$PROJECT"\s*$/m);
    expect(workflow).toMatch(/^\s+PROJECT: \$\{\{ matrix\.project \}\}\s*$/m);
    expect(workflow).toMatch(/playwright install --with-deps "\$BROWSER"/);
    expect(workflow).toMatch(/^\s+BROWSER: \$\{\{ matrix\.browser \}\}\s*$/m);
  });

  it("every project of the mocks config is in the job's matrix, with the browser it runs in", () => {
    const legs = [...workflow.matchAll(/- project: (\S+)\s+browser: (\S+)/g)].map((m) => ({
      project: m[1],
      browser: m[2],
    }));
    const projects = (config.projects ?? []).map((project) => ({
      project: project.name,
      browser: project.use?.browserName ?? project.use?.defaultBrowserType,
    }));
    expect(legs).toEqual(expect.arrayContaining(projects));
    expect(legs).toHaveLength(projects.length);
  });
});
