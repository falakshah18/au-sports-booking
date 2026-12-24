import { screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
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
        await waitFor(() =>
          expect(document.title).toContain('Ahmedabad University Sports Booking'),
        );
        // The lazy page has rendered (the skip link's target and the page heading exist).
        await waitFor(() => expect(document.querySelector('#main h1')).not.toBeNull());
        if (outcome === 'no_access') await findByText("You don't have access to this page");
        // Data has loaded (no busy region, no loading skeleton). An image's own shimmer is left
        // out: jsdom never loads images, so it would wait for ever (ID checks shows the photos once
        // the queue arrives; before 23 Dec 2026 this scan ran on the loading flash instead).
        await waitFor(() =>
          expect(
            container.querySelector(
              '[aria-busy="true"], .animate-pulse:not([data-image-placeholder])',
            ),
          ).toBeNull(),
        );
        // The scan is of this page, not of wherever a guard sent us.
        expect(router.state.location.pathname).toBe(path);
        expect(await axeViolations()).toEqual([]);
      },
    );
  });
}

/*
 * Page states the route scan above doesn't reach with the default mock data (21-22 Dec 2026): the
 * "visit the Sports Office" notice, the renewal notice that sends to the rules first, a published
 * privacy notice, the editor's "Not published" banner, and a long staff reason.
 */
describe('axe on page states beyond the defaults', () => {
  const STATES: [string, PersonaId, string, () => void, string][] = [
    [
      'rejected, visit the office',
      'student_rejected',
      '/rejected',
      () => {
        const user = findUser('u-student-rejected')!;
        user.allow_reupload = false;
        user.rejection_reason = `https://drive.example/${'x'.repeat(300)}`;
      },
      'Please visit the Sports Office',
    ],
    [
      'access ended, rules first',
      'student_expired',
      '/reverify',
      () => {
        findUser('u-student-expired')!.terms_version = '2026-12-14';
      },
      'Read and agree to the terms',
    ],
    [
      'published privacy notice',
      'signed_out',
      '/privacy',
      () => {
        db.privacyVersions.push({
          version: '2027-01-05',
          body: '## Who we are\nWrite to sports@ahduni.edu.in.\n- One\n- Two\n## Next\nhttps://ahduni.edu.in/',
          published_at: '2027-01-05T05:00:00Z',
          published_by_name: 'Sonia Mehta',
        });
      },
      'Write to',
    ],
  ];

  for (const viewport of [PHONE, DESKTOP]) {
    it.each(STATES)(`%s (${viewport.name})`, async (_label, persona, path, arrange, shown) => {
      setViewport(viewport);
      arrange();
      const { router } = renderApp(path, { persona });
      await waitFor(() => expect(document.body.textContent).toContain(shown), { timeout: 5_000 });
      expect(router.state.location.pathname).toBe(path);
      expect(await axeViolations()).toEqual([]);
    });
  }

  it('the editor\'s "Not published" banner after someone else published', async () => {
    setViewport(DESKTOP);
    const { user } = renderApp('/admin/privacy', { persona: 'super_admin' });
    const box = await screen.findByRole('textbox', { name: /The notice/ }, { timeout: 5_000 });
    await user.type(box, ' Mine.');
    db.privacyVersions.push({
      version: '2027-01-05',
      body: 'Theirs.',
      published_at: '2027-01-05T05:00:00Z',
      published_by_name: 'Ravi Kumar',
    });
    await user.click(
      within(screen.getByRole('main')).getAllByRole('button', { name: 'Publish new version' })[0],
    );
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );
    await screen.findByText('Not published');
    expect(await axeViolations()).toEqual([]);
  });
});
