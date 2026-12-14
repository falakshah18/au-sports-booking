import { screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import type { PersonaId } from '@/mocks/personas';
import { renderApp } from '@/test/app';
import { GUIDES } from './content';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const guideIds = () => Array.from(document.querySelectorAll('li[id]')).map((l) => l.id);

const EVERYONE = ['your-role', 'student-emails', 'student-cannot-book'];
const READ_ONLY = ['whos-playing', 'download-history'];
const RECEPTION = [
  'check-id',
  'reject-id',
  'approve-several',
  'fix-or-stop-access',
  'mark-no-show',
  'cancel-booking',
  'block-courts',
  'download-history',
];
const SUPER_ADMIN = GUIDES.map((g) => g.id).filter((id) => id !== 'whos-playing');

async function openHelp(path: string, persona: PersonaId) {
  const view = renderApp(path, { persona });
  await screen.findByRole('heading', { level: 1, name: 'Help & how-to' });
  return view;
}

describe('Help & how-to: only guides the role can use', () => {
  it.each([
    ['super_admin', SUPER_ADMIN],
    ['reception_admin', ['your-role', ...RECEPTION, 'student-emails', 'student-cannot-book']],
    ['view_only', ['your-role', ...READ_ONLY, 'student-emails', 'student-cannot-book']],
  ] as const)('%s', async (persona, ids) => {
    await openHelp('/admin/help', persona);
    expect(guideIds().sort()).toEqual([...ids].sort());
    for (const id of EVERYONE) expect(guideIds()).toContain(id);
  });

  it('hides the ID check guides from a Reception admin when only Super admins approve IDs', async () => {
    db.settings.id_approver_roles = ['super_admin'];
    await openHelp('/admin/help', 'reception_admin');
    expect(guideIds()).toContain('mark-no-show');
    for (const id of ['check-id', 'reject-id', 'approve-several', 'fix-or-stop-access']) {
      expect(guideIds()).not.toContain(id);
    }
  });
});

describe('Help & how-to: every guide renders and every anchor resolves', () => {
  it.each(SUPER_ADMIN)('/admin/help#%s opens that guide only', async (id) => {
    await openHelp(`/admin/help#${id}`, 'super_admin');
    const item = document.getElementById(id)!;
    expect(item).not.toBeNull();
    const details = Array.from(document.querySelectorAll('details'));
    expect(details.filter((d) => d.open)).toEqual([item.querySelector('details')]);
    expect(item.querySelector('summary')!.textContent).toContain(
      GUIDES.find((g) => g.id === id)!.title,
    );
    expect(item.querySelectorAll('ol > li')).toHaveLength(
      GUIDES.find((g) => g.id === id)!.steps.length,
    );
    expect(item.textContent).not.toMatch(/[{}]|undefined|NaN/);
  });

  it('opens the read-only Today guide for View only', async () => {
    await openHelp('/admin/help#whos-playing', 'view_only');
    expect(document.getElementById('whos-playing')!.querySelector('details')!.open).toBe(true);
  });

  it.each(['#nope', '#', '#%22%3E%3Cimg%20src%3Dx%3E', '#check-id%20', '#CHECK-ID'])(
    'a strange or unknown anchor (%s) opens nothing and breaks nothing',
    async (hash) => {
      await openHelp(`/admin/help${hash}`, 'super_admin');
      expect(guideIds()).toHaveLength(SUPER_ADMIN.length);
      expect(Array.from(document.querySelectorAll('details')).some((d) => d.open)).toBe(false);
      expect(document.querySelector('img[src="x"]')).toBeNull();
    },
  );

  it('opens nothing for an anchor the role cannot use', async () => {
    await openHelp('/admin/help#check-id', 'view_only');
    expect(document.getElementById('check-id')).toBeNull();
    expect(Array.from(document.querySelectorAll('details')).some((d) => d.open)).toBe(false);
  });
});

describe('Help & how-to: live values and structure', () => {
  it('shows the live no-show wait and renewal period from Booking rules', async () => {
    db.settings.no_show_after_mins = 20;
    db.settings.verification_validity_months = 12;
    await openHelp('/admin/help#mark-no-show', 'super_admin');
    expect(document.getElementById('mark-no-show')!.textContent).toContain(
      'The No-show button shows from 20 minutes after the start.',
    );
    expect(document.getElementById('check-id')!.textContent).toContain('today plus 12 months');
    expect(document.getElementById('booking-rules')!.textContent).toContain(
      '(now every 12 months)',
    );
  });

  it('says "from the start" when no-shows can be marked straight away', async () => {
    db.settings.no_show_after_mins = 0;
    await openHelp('/admin/help#mark-no-show', 'reception_admin');
    expect(document.getElementById('mark-no-show')!.textContent).toContain(
      'The No-show button shows from the start.',
    );
  });

  it('uses real headings and ordered lists', async () => {
    await openHelp('/admin/help#mark-no-show', 'super_admin');
    const guide = document.getElementById('mark-no-show')!;
    expect(guide.querySelector('details')!.open).toBe(true);
    expect(guide.querySelector('ol')).not.toBeNull();
    expect(Array.from(guide.querySelectorAll('h2')).map((h) => h.textContent)).toEqual([
      'What students see',
      'If something goes wrong',
    ]);
  });

  it('uses native disclosure widgets, closed until opened', async () => {
    await openHelp('/admin/help', 'view_only');
    const details = Array.from(document.querySelectorAll('details'));
    expect(details).toHaveLength(5);
    expect(details.every((d) => !d.open)).toBe(true);
    expect(screen.getByText('Still stuck? Ask a Super admin in the sports office.')).toBeVisible();
  });
});
