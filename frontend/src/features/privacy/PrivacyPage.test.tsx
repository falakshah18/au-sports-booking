import { screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { renderApp } from '@/test/app';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const SECTIONS = [
  'Who we are',
  'What we collect and why',
  'Who can see it',
  'How long we keep it',
  'Your choices',
  'Contact and complaints',
];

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
    expect(screen.getByText(/deleted 6 months after your/)).toBeVisible();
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

  it('is linked from Help & how-to', async () => {
    renderApp('/admin/help', { persona: 'super_admin' });
    expect(await screen.findByRole('link', { name: 'How we use your data' })).toHaveAttribute(
      'href',
      '/privacy',
    );
  });
});
