import { screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';
import { GUIDES, guideWords } from './content';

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

describe('guide content rules', () => {
  it.each(GUIDES.map((g) => [g.id, g] as const))('%s is short and well formed', (_id, g) => {
    expect(g.steps.length).toBeGreaterThan(0);
    expect(g.steps.length).toBeLessThanOrEqual(7);
    expect(guideWords(g)).toBeLessThanOrEqual(200);
  });

  it('has unique ids', () => {
    expect(new Set(GUIDES.map((g) => g.id)).size).toBe(GUIDES.length);
  });
});

describe('Help & how-to: only guides the role can use', () => {
  it.each([
    [
      'super_admin',
      [
        'your-role',
        ...RECEPTION.slice(0, 7),
        'booking-rules',
        'courts-and-spots',
        'add-staff',
        'download-history',
        'student-emails',
        'student-cannot-book',
      ],
    ],
    ['reception_admin', ['your-role', ...RECEPTION, 'student-emails', 'student-cannot-book']],
    ['view_only', ['your-role', ...READ_ONLY, 'student-emails', 'student-cannot-book']],
  ] as const)('%s', async (persona, ids) => {
    renderApp('/admin/help', { persona });
    await screen.findByRole('heading', { level: 1, name: 'Help & how-to' });
    expect(guideIds().sort()).toEqual([...ids].sort());
    for (const id of EVERYONE) expect(guideIds()).toContain(id);
  });

  it('shows the live no-show minutes and renewal period, with real headings and lists', async () => {
    renderApp('/admin/help#mark-no-show', { persona: 'super_admin' });
    await screen.findByRole('heading', { level: 1, name: 'Help & how-to' });
    const guide = document.getElementById('mark-no-show')!;
    expect(guide.querySelector('details')!.open).toBe(true);
    expect(guide.querySelector('ol')).not.toBeNull();
    expect(guide.textContent).toMatch(/Wait until \d+ minutes after the start/);
    expect(guide.textContent).not.toContain('{');
    expect(guide.querySelector('h2')?.textContent).toBe('What students see');
    expect(document.getElementById('check-id')!.textContent).toMatch(
      /today plus every \d+ months?/,
    );
  });

  it('uses native disclosure widgets, closed until opened', async () => {
    renderApp('/admin/help', { persona: 'view_only' });
    await screen.findByRole('heading', { level: 1, name: 'Help & how-to' });
    const details = Array.from(document.querySelectorAll('details'));
    expect(details).toHaveLength(5);
    expect(details.every((d) => !d.open)).toBe(true);
    expect(screen.getByText('Still stuck? Ask a Super admin in the sports office.')).toBeVisible();
  });
});
