import { screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import type { PersonaId } from '@/mocks/personas';
import { renderApp } from '@/test/app';

/*
 * axe-core over every route for every persona, against the MSW mock backend (#92). jsdom has no
 * layout, so colour contrast and target size are checked separately (docs/04-engineering/accessibility-audit.md).
 * Fails on any violation, whatever its impact.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const STAFF: PersonaId[] = ['super_admin', 'reception_admin', 'view_only'];
const STAFF_PATHS = [
  '/admin',
  '/admin/today',
  '/admin/verifications',
  '/admin/blocks',
  '/admin/venues',
  '/admin/programs',
  '/admin/staff',
  '/admin/settings',
  '/admin/history',
  '/admin/audit',
  '/admin/more',
  '/admin/help',
];

const cases: [PersonaId, string][] = [
  ['signed_out', '/login'],
  ['signed_out', '/no-such-page'],
  ['student_new', '/onboarding/details'],
  ['student_new', '/onboarding/photos'],
  ['student_new', '/terms'],
  ['student_pending', '/pending'],
  ['student_pending', '/book'],
  ['student_rejected', '/rejected'],
  ['student_expired', '/reverify'],
  ['student_approved', '/book'],
  ['student_approved', '/my-bookings'],
  ['student_approved', '/profile'],
  ...STAFF.flatMap((p) => STAFF_PATHS.map((path): [PersonaId, string] => [p, path])),
];

describe('axe: no violations on any route', () => {
  it.each(cases)('%s at %s', async (persona, path) => {
    const { container } = renderApp(path, { persona });
    await waitFor(() => expect(document.title).toContain('AU Sports Booking'));
    await waitFor(() =>
      expect(container.querySelector('[aria-busy="true"], .animate-pulse')).toBeNull(),
    );
    const { violations } = await axe.run(document.body, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(
      violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    ).toEqual([]);
  });
});

describe('axe: with a sheet or dialog open', () => {
  it('the confirm-booking sheet', async () => {
    const { user } = renderApp('/book', { persona: 'student_approved' });
    const slot = await screen.findAllByRole('button', { name: /left|available/i });
    await user.click(slot.find((b) => !(b as HTMLButtonElement).disabled)!);
    const dialog = await screen.findByRole('dialog');
    const { violations } = await axe.run(dialog, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(violations.map((v) => v.id)).toEqual([]);
  });
});
