import { screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonaId } from '@/mocks/personas';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';
import { env } from '@/lib/env';

// The built-in env object is read-only; a mutable copy lets each test set the build-time contact.
vi.mock('@/lib/env', async (importOriginal) => {
  const actual = await importOriginal<{ env: Record<string, unknown> }>();
  return { ...actual, env: { ...actual.env } };
});
const mockedEnv = env as { privacyContactEmail: string };

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  mockedEnv.privacyContactEmail = '';
});

const SECTIONS = [
  'Who we are',
  'What we collect and why',
  'Who can see it',
  'How long we keep it',
  'Your choices',
  'If you are under 18',
  'Contact and complaints',
];

/** The text of the section whose heading is `name`. */
async function section(name: string): Promise<HTMLElement> {
  const heading = await screen.findByRole('heading', { level: 2, name });
  const region = heading.closest('section');
  if (!region) throw new Error(`No section for ${name}`);
  return region;
}

const pageText = () => document.body.textContent ?? '';

describe('Privacy notice (/privacy)', () => {
  it('loads signed out with every section and the version', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'How we use your data' }),
    ).toBeVisible();
    for (const name of SECTIONS) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeVisible();
    }
    expect(screen.getByText(/Version 0\.1/)).toBeVisible();
    expect(screen.getByRole('link', { name: /Back to AU Sports Booking/ })).toHaveAttribute(
      'href',
      '/',
    );
  });

  it('says other students see counts only and photos go to ID approvers only', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    expect(await screen.findByText(/Other students never see your name/)).toBeVisible();
    expect(screen.getByText(/shown only to the sports office staff who check IDs/)).toBeVisible();
    expect(screen.getByText(/deleted 6 months after your access ends/)).toBeVisible();
  });

  it('is linked from Sign in and Profile', async () => {
    const signedOut = renderApp('/login', { persona: 'signed_out' });
    expect(await screen.findByRole('link', { name: 'How we use your data' })).toHaveAttribute(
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

  it('covers students under 18 and leaves parental consent to AU legal (H5)', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    const under18 = await section('If you are under 18');
    expect(under18).toHaveTextContent(/students under 18/);
    expect(under18).toHaveTextContent(/never track you or show you advertising/);
    // Launch blocker until AU legal answers in writing: a clearly marked gap, not an assumption.
    expect(under18).toHaveTextContent(/TO_CONFIRM: AU legal.*parent or guardian/);
    expect(pageText()).not.toMatch(/exemption/i);
  });

  it('shows the configured grievance contact as a mail link, never hard-coded (H5, 17 Dec)', async () => {
    mockedEnv.privacyContactEmail = 'privacy-contact@example.test';
    renderApp('/privacy', { persona: 'signed_out' });
    const contact = await section('Contact and complaints');
    expect(
      within(contact).getByRole('link', { name: 'privacy-contact@example.test' }),
    ).toHaveAttribute('href', 'mailto:privacy-contact@example.test');
    expect(contact).not.toHaveTextContent(/TO_CONFIRM: grievance contact/);
    expect(contact).toHaveTextContent(/Data Protection Board of India/);
    expect(pageText()).not.toMatch(/@gmail\.com/i);
  });

  it('wraps a very long contact address instead of widening the page', async () => {
    const long = `${'a'.repeat(64)}@${'b'.repeat(60)}.${'c'.repeat(60)}.ahduni.edu.in`;
    mockedEnv.privacyContactEmail = long;
    renderApp('/privacy', { persona: 'signed_out' });
    const contact = await section('Contact and complaints');
    const link = within(contact).getByRole('link', { name: long });
    expect(link).toHaveAttribute('href', `mailto:${long}`);
    expect(link).toHaveClass('break-all');
  });

  it('shows a visible "not configured" gap when the contact is unset', async () => {
    mockedEnv.privacyContactEmail = '';
    renderApp('/privacy', { persona: 'signed_out' });
    const contact = await section('Contact and complaints');
    expect(contact).toHaveTextContent(/TO_CONFIRM: grievance contact not configured yet/);
    expect(within(contact).queryByRole('link', { name: /@/ })).toBeNull();
  });

  it('sends requests to the sports office desk until it has an inbox it reads (F6)', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    const choices = await section('Your choices');
    expect(choices).toHaveTextContent(/visit the sports office/);
    expect(choices).toHaveTextContent(/bring your AU ID card/);
    expect(choices).toHaveTextContent(/TO_CONFIRM: the sports office's request inbox/);
    expect(choices).toHaveTextContent(/within 7 days/);
  });

  it('lists what the app really collects (F10, #155, #216)', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    const collect = await section('What we collect and why');
    expect(collect).not.toHaveTextContent(/programme|graduation year/i);
    expect(collect).toHaveTextContent(/whether you played or cancelled/);
    expect(collect).not.toHaveTextContent(/if you give it/);
    expect(collect).toHaveTextContent(/which version of the terms and conditions you accepted/);
    expect(collect).toHaveTextContent(/the reason, if it was rejected or your access was stopped/);
    expect(collect).toHaveTextContent(/We do not collect your phone number/);
  });

  it('states the decided retention (A2, G28, G29) and the 90-day email copies', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    const keep = await section('How long we keep it');
    expect(keep).toHaveTextContent(/deleted 6 months after your access ends/);
    expect(keep).toHaveTextContent(
      /never approved.*deleted 6 months after your last upload or rejection/,
    );
    expect(keep).toHaveTextContent(/no longer linked to your name or email/);
    expect(keep).toHaveTextContent(/Copies of the emails we send you are deleted after 90 days/);
    expect(keep).not.toHaveTextContent(/TO_CONFIRM: how long booking records/);
  });

  it('speaks to faculty and staff who play as well as students (R7)', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    expect(await section('Who we are')).toHaveTextContent(/students, faculty and staff who play/);
    expect(await section('What we collect and why')).toHaveTextContent(
      /current AU student, faculty or staff member/,
    );
  });

  it('stays marked as a draft while any value is still to be confirmed', async () => {
    renderApp('/privacy', { persona: 'signed_out' });
    await screen.findByRole('heading', { level: 1, name: 'How we use your data' });
    if (pageText().includes('TO_CONFIRM')) {
      expect(screen.getByText(/^Version /)).toHaveTextContent(/draft, not yet approved/);
    }
  });

  it('opens for every student stage and staff role, never redirected', async () => {
    const personas: PersonaId[] = [
      'student_new',
      'student_pending',
      'student_rejected',
      'student_expired',
      'student_approved',
      'super_admin',
      'admin',
    ];
    for (const persona of personas) {
      const view = renderApp('/privacy', { persona });
      expect(
        await screen.findByRole('heading', { level: 1, name: 'How we use your data' }),
      ).toBeVisible();
      expect(view.router.state.location.pathname).toBe('/privacy');
      view.unmount();
    }
  });

  it('is where the terms page link goes (#216)', async () => {
    const { user, router } = renderApp('/terms', { persona: 'student_new' });
    await user.click(await screen.findByRole('link', { name: 'privacy notice' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'How we use your data' }),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe('/privacy');
  });

  it('gives every link to the notice a 44 px touch target', async () => {
    const pages: [string, PersonaId][] = [
      ['/login', 'signed_out'],
      ['/profile', 'student_approved'],
      ['/admin/more', 'super_admin'],
    ];
    for (const [path, persona] of pages) {
      const view = renderApp(path, { persona });
      expect(await screen.findByRole('link', { name: 'How we use your data' })).toHaveClass(
        'min-h-11',
      );
      view.unmount();
    }
  });

  it.each([
    ['unset', ''],
    ['configured', 'privacy-office@ahduni.edu.in'],
  ])('has no axe accessibility violations (contact %s)', async (_state, contactEmail) => {
    mockedEnv.privacyContactEmail = contactEmail;
    const { container } = renderApp('/privacy', { persona: 'signed_out' });
    await screen.findByRole('heading', { level: 1, name: 'How we use your data' });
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
