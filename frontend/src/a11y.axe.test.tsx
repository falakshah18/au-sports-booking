import { findUser } from '@/mocks/rules';
import { MOCK_TERMS } from '@/mocks/terms';
import { waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { saveDetailsDraft } from '@/features/onboarding/draft';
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
 * State a page needs before it can be opened at all. The photos step needs step 1 (the details);
 * a new student has them only as the draft step 1 saves. A route that redirects without its state
 * fails the "stays on the page" check below, so it can't be skipped silently.
 */
const acceptTermsFirst = () => {
  // The rules gate (#86) comes before the onboarding steps: a new student has agreed by then.
  const student = findUser('u-student-new')!;
  student.terms_version = MOCK_TERMS.version;
  student.terms_accepted_at = new Date().toISOString();
};
const PRECONDITIONS: Record<string, () => void> = {
  '/onboarding/details': acceptTermsFirst,
  '/onboarding/photos': () => {
    acceptTermsFirst();
    saveDetailsDraft({ program_id: 1, admission_year: 2025, graduation_year: 2029 });
  },
};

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
  it('covers every page, including /terms and the photos step with the terms tick', () => {
    const paths = new Set(CASES.map((c) => c.path));
    for (const page of routeInventory(routes).pages) {
      expect(paths).toContain(page.path === '*' ? UNKNOWN_PATH : page.path);
    }
    expect(paths).toContain('/terms');
    expect(CASES).toContainEqual({
      persona: 'student_new',
      path: '/onboarding/photos',
      outcome: 'page',
    });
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
