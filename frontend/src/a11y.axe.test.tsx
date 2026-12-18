import { waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { toMe } from '@/mocks/rules';
import { currentUser } from '@/mocks/utils';
import { routes } from '@/router';
import { axeViolations, clearViewport, DESKTOP, PHONE, setViewport } from '@/test/a11y';
import { renderApp } from '@/test/app';
import { guardOutcome, routeInventory, type GuardOutcome } from '@/test/routeInventory';

/*
 * axe-core over every page in src/router.tsx, for every mock persona the route's guards let in
 * (and, for staff pages that need a permission, the staff who get "You don't have access"), on a
 * phone and a desktop viewport, against the MSW mock backend (#92). The list is read from the
 * router, so a new route is scanned without editing this file. Any violation fails.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  clearViewport();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  sessionStorage.clear();
});

/**
 * State a page needs before it can be opened at all (none today: the photos step is the whole
 * onboarding, and /terms opens for every stage). A route that redirects without its state fails
 * the "stays on the page" check below, so it can't be skipped silently.
 */
const PRECONDITIONS: Record<string, () => void> = {};

/** A path for the not-found page. */
const UNKNOWN_PATH = '/no-such-page';

function outcomeFor(persona: PersonaId, guards: Parameters<typeof guardOutcome>[1]): GuardOutcome {
  setPersonaId(persona);
  const user = currentUser();
  return guardOutcome(user ? toMe(user) : null, guards);
}

interface Case {
  persona: PersonaId;
  path: string;
  outcome: Exclude<GuardOutcome, 'redirect'>;
}

function buildCases(): Case[] {
  resetDb();
  const cases: Case[] = [];
  for (const page of routeInventory(routes).pages) {
    for (const { id: persona } of PERSONAS) {
      const outcome = outcomeFor(persona, page.guards);
      if (outcome === 'redirect') continue;
      cases.push({ persona, path: page.path === '*' ? UNKNOWN_PATH : page.path, outcome });
    }
  }
  return cases;
}

const CASES = buildCases();

describe('the route list comes from the router', () => {
  it('covers every page, including /terms and the photos step (behind the rules gate)', () => {
    const paths = new Set(CASES.map((c) => c.path));
    for (const page of routeInventory(routes).pages) {
      expect(paths).toContain(page.path === '*' ? UNKNOWN_PATH : page.path);
    }
    expect(paths).toContain('/terms');
    expect(CASES).toContainEqual({ persona: 'student_new', path: '/terms', outcome: 'page' });
    // The photos step is behind the rules gate (ADR-014): a student who must still accept is sent
    // to /terms, so it is scanned for the waiting student, who accepted before sending photos.
    expect(CASES).toContainEqual({
      persona: 'student_pending',
      path: '/onboarding/photos',
      outcome: 'page',
    });
    expect(CASES).not.toContainEqual(
      expect.objectContaining({ persona: 'student_new', path: '/onboarding/photos' }),
    );
    expect(CASES.filter((c) => c.outcome === 'no_access').length).toBeGreaterThan(0);
  });
});

for (const viewport of [PHONE, DESKTOP]) {
  describe(`axe on ${viewport.name} (${viewport.width}px): no violations`, () => {
    it.each(CASES.map((c) => [c.path, c.persona, c] as const))(
      '%s as %s',
      async (path, persona, { outcome }) => {
        setViewport(viewport);
        PRECONDITIONS[path]?.();
        const { router, container, findByText } = renderApp(path, { persona });
        await waitFor(() => expect(document.title).toContain('AU Sports Booking'));
        // The lazy page has rendered (the skip link's target and the page heading exist).
        await waitFor(() => expect(document.querySelector('#main h1')).not.toBeNull());
        if (outcome === 'no_access') await findByText("You don't have access to this page");
        await waitFor(() =>
          expect(container.querySelector('[aria-busy="true"], .animate-pulse')).toBeNull(),
        );
        // The scan is of this page, not of wherever a guard sent us.
        expect(router.state.location.pathname).toBe(path);
        expect(await axeViolations()).toEqual([]);
      },
    );
  });
}
