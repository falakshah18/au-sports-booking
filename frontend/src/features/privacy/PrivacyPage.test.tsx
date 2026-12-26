import { screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import type { PersonaId } from '@/mocks/personas';
import { api, apiError } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { DEFAULT_NOTICE, DEFAULT_NOTICE_UPDATED } from './defaultNotice';

/*
 * The public privacy notice (/privacy, #103), rewritten 21-22 Dec 2026: the text is the one a
 * Super admin last published (`GET /privacy`), or the built-in notice before the first publication
 * or when the notice can't be loaded. "Last updated" replaces the version and draft marks.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

/** The built-in notice's section headings, in order. */
const SECTIONS = [
  'Who we are',
  'What we collect and why',
  'Booking records',
  'Who can see your data',
  'How long we keep it',
  'Your choices',
  'Contact and complaints',
];

/** The text from the section heading `name` up to the next heading. */
async function section(name: string): Promise<string> {
  const heading = await screen.findByRole('heading', { level: 2, name });
  let text = '';
  for (let node = heading.nextElementSibling; node && node.tagName !== 'H2';) {
    text += ` ${node.textContent ?? ''}`;
    node = node.nextElementSibling;
  }
  return text;
}

const WAIT = { timeout: 5_000 };
const pageText = () => document.body.textContent ?? '';

describe('Privacy notice (/privacy)', () => {
  it('loads signed out with the built-in notice, "Last updated" and a way back', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    expect(screen.getByText('Ahmedabad University · Sports')).toBeVisible();
    expect(await screen.findByText('Last updated 26 December 2026')).toBeVisible();
    expect(DEFAULT_NOTICE_UPDATED).toBe('2026-12-26');
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
    ).toEqual(SECTIONS);
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/');
    // Since 24 Dec 2026 the notice sits in the terms shell: the red app bar (University logo)
    // above the layout's single <main>. Signed out there is no account menu, and the way back
    // is the in-page Back link (the installed app has no browser chrome to go back with).
    const banners = screen.getAllByRole('banner');
    expect(banners.some((banner) => within(banner).queryByAltText('Ahmedabad University'))).toBe(
      true,
    );
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
  });

  it('keeps the terms shell and account menu for a signed-in reader', async () => {
    renderApp('/privacy', { persona: 'super_admin' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
    const banner = screen
      .getAllByRole('banner')
      .find((candidate) => within(candidate).queryByAltText('Ahmedabad University'));
    expect(banner).toBeDefined();
    const menu = await screen.findByRole('button', { name: /Account menu/ });
    expect(banner).toContainElement(menu);
  });

  it('shows no version, no draft mark, no TO_CONFIRM gaps and no under-18 section', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    await screen.findByText(/^Last updated /);
    expect(pageText()).not.toMatch(/Version|draft|TO_CONFIRM/);
    expect(pageText()).not.toMatch(/under 18|parent or guardian/i);
    expect(screen.queryByRole('heading', { name: /under 18/i })).not.toBeInTheDocument();
    // The University is never "AU" on the page.
    expect(pageText()).not.toMatch(/\bAU\b/);
  });

  it('shows the built-in notice when the API has no published one (body null)', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    expect(await screen.findByText(/Other students never see your name/)).toBeVisible();
  });

  it.each([
    ['a network failure', () => HttpResponse.error()],
    ['a 500', () => apiError(500, 'INTERNAL_ERROR', 'Something went wrong.')],
    ['a 404', () => apiError(404, 'NOT_FOUND', 'Not found.')],
    ['an empty body', () => HttpResponse.json({ version: 'x', body: '', published_at: null })],
  ])('still shows the built-in notice after %s', async (_label, reply) => {
    server.use(http.get(api('/privacy'), reply));
    renderApp('/privacy', { persona: 'signed_out' });
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Who we are' }, WAIT),
    ).toBeVisible();
    expect(screen.getByText('Last updated 26 December 2026')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the published notice and its date instead of the built-in one', async () => {
    server.use(
      http.get(api('/privacy'), () =>
        HttpResponse.json({
          version: '2027-01-05',
          body: '## About this notice\nPublished by the Sports Office.\n- One point.',
          published_at: '2027-01-05T10:30:00+05:30',
        }),
      ),
    );
    renderApp('/privacy', { persona: 'signed_out' });
    expect(
      await screen.findByRole('heading', { level: 2, name: 'About this notice' }),
    ).toBeVisible();
    expect(screen.getByText('Published by the Sports Office.')).toBeVisible();
    expect(screen.getByRole('listitem')).toHaveTextContent('One point.');
    expect(screen.getByText('Last updated 5 January 2027')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Who we are' })).not.toBeInTheDocument();
  });

  it('shows what a Super admin published from the editor (mock API end to end)', async () => {
    const editor = renderApp('/admin/privacy', { persona: 'super_admin' });
    const box = await screen.findByRole('textbox', { name: /The notice/ });
    await editor.user.clear(box);
    await editor.user.type(box, '## New notice{enter}Freshly published.');
    await editor.user.click(screen.getByRole('button', { name: 'Publish new version' }));
    await editor.user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );
    await screen.findByText(/^Published version /);
    editor.unmount();

    renderApp('/privacy', { persona: 'signed_out' });
    expect(await screen.findByText('Freshly published.')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Who we are' })).not.toBeInTheDocument();
  });
});

describe('what the built-in notice says', () => {
  it('says other students see counts only and photos go to ID approvers only', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    const who = await section('Who can see your data');
    expect(who).toMatch(/Other students never see your name/);
    expect(who).toMatch(/shown only to the sports office staff who check IDs/);
  });

  it('uses ID card photos only to verify, and says so (21 Dec 2026)', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    expect(await section('What we collect and why')).toMatch(
      /used only to verify that you are a current student, faculty or staff member of the University, and for no other purpose/,
    );
  });

  it('explains the booking records kept for damage and incidents', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    const records = await section('Booking records');
    expect(records).toMatch(/we keep a record of who booked each court and for which hour/);
    expect(records).toMatch(
      /If a facility or piece of equipment is damaged, or an incident is reported/,
    );
  });

  it('lists what the app really collects (F10, #155, #216)', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    const collect = await section('What we collect and why');
    expect(collect).not.toMatch(/programme|graduation year/i);
    expect(collect).toMatch(/whether you played or cancelled/);
    expect(collect).toMatch(
      /which versions of the terms and conditions and of this notice you agreed to/,
    );
    expect(collect).toMatch(/the reason if it was rejected or your access was stopped/);
    expect(collect).toMatch(/We do not collect your phone number/);
  });

  it('states the decided retention (A2, G28, G29) and the 90-day app email record', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    const keep = await section('How long we keep it');
    expect(keep).toMatch(/deleted 6 months after your access ends/);
    expect(keep).toMatch(
      /never approved, your details and photos are deleted 6 months after your last upload or rejection/,
    );
    expect(keep).toMatch(/no longer linked to your name or email/);
    expect(keep).toMatch(/Our app deletes its own record of the emails it sends you after 90 days/);
    expect(keep).toMatch(/Copies kept in the sending mailbox follow the University's email rules/);
    expect(keep).not.toMatch(/Copies of the emails we send you are deleted/);
  });

  it('sends requests to the Sports Office, by email or in person, within 7 days', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    const choices = await section('Your choices');
    expect(choices).toMatch(
      /visit the Sports Office in the Office of the Dean of Students, University Centre/,
    );
    expect(choices).toMatch(/with your University ID card/);
    expect(choices).toMatch(/within 7 days/);
  });

  it('makes the contacts tappable: email, Help Desk number and the grievance page', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    await section('Contact and complaints');
    for (const link of screen.getAllByRole('link', { name: 'sports@ahduni.edu.in' })) {
      expect(link).toHaveAttribute('href', 'mailto:sports@ahduni.edu.in');
    }
    expect(screen.getByRole('link', { name: '079 6191 1001' })).toHaveAttribute(
      'href',
      'tel:+917961911001',
    );
    const grievance = screen.getByRole('link', { name: 'ahduni.edu.in/institutional-compliance' });
    expect(grievance).toHaveAttribute('href', 'https://ahduni.edu.in/institutional-compliance/');
    expect(grievance).toHaveAttribute('target', '_blank');
    expect(grievance).toHaveAttribute('rel', 'noopener noreferrer');
    expect(pageText()).toMatch(/Data Protection Board of India/);
    expect(pageText()).not.toMatch(/@gmail\.com/i);
  });

  it('speaks to faculty and staff who play as well as students (R7)', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    expect(await section('Who we are')).toMatch(/students, faculty and staff of the University/);
  });

  it('is plain text with headings, bullets and paragraphs only', () => {
    expect(DEFAULT_NOTICE).not.toMatch(/[<>]/);
    expect(DEFAULT_NOTICE.split('\n').filter((line) => line.startsWith('## '))).toHaveLength(
      SECTIONS.length,
    );
  });
});

describe('getting to the notice', () => {
  it('is linked from Sign in ("Privacy") and Profile ("How we use your data")', async () => {
    const signedOut = renderApp('/login', { persona: 'signed_out' });
    expect(await screen.findByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'href',
      '/privacy',
    );
    signedOut.unmount();
    renderApp('/profile', { persona: 'student_approved' });
    expect(await screen.findByRole('link', { name: 'How we use your data' })).toHaveAttribute(
      'href',
      '/privacy',
    );
  });

  it('opens for every student stage and staff role, never redirected', async () => {
    const personas: PersonaId[] = [
      'student_new',
      'student_pending',
      'student_rejected',
      'student_expired',
      'student_terms',
      'student_approved',
      'super_admin',
      'admin',
    ];
    for (const persona of personas) {
      const view = renderApp('/privacy', { persona });
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Privacy notice' }),
      ).toBeVisible();
      expect(view.router.state.location.pathname).toBe('/privacy');
      view.unmount();
    }
  });

  it('is where the terms page link goes (#216)', async () => {
    const { user, router } = renderApp('/terms', { persona: 'student_new' });
    await user.click(await screen.findByRole('link', { name: 'privacy notice' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/privacy');
  });

  it('gives the "How we use your data" links a 44 px touch target', async () => {
    const pages: [string, PersonaId][] = [
      ['/profile', 'student_approved'],
      ['/admin/more', 'super_admin'],
    ];
    for (const [path, persona] of pages) {
      const view = renderApp(path, { persona });
      const link = await screen.findByRole('link', { name: 'How we use your data' });
      expect(link.className).toMatch(/\bmin-h-1[1-3]\b/);
      view.unmount();
    }
  });
});

describe('accessibility', () => {
  it.each([
    ['built-in', null],
    ['published', '## Heading\nText with sports@ahduni.edu.in.\n- A bullet.'],
  ])('has no axe violations (%s notice)', async (_state, body) => {
    if (body) {
      server.use(
        http.get(api('/privacy'), () =>
          HttpResponse.json({ version: '2027-01-05', body, published_at: '2027-01-05T10:30:00Z' }),
        ),
      );
    }
    const { container } = renderApp('/privacy', { persona: 'signed_out' });
    await screen.findByText(/^Last updated /);
    const results = await axe.run(container, {
      // jsdom has no layout, so colour contrast can't be measured here.
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main');
    expect(within(main).getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});
