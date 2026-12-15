import { screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { renderApp } from '@/test/app';

/*
 * Product question (#89 R3 / #86, 15 Dec 2026 audit of #264): when a Super admin publishes new
 * rules, a student who is still WAITING for their ID check owes the new version too (approval
 * refuses until they accept it). Today /pending tells them to "Send your details again and tick
 * the box", i.e. retake and re-upload both ID photos, although the API already lets them accept
 * on its own (`POST /me/terms`) and approval then goes ahead. The test below pins the lighter
 * gate ("Agree to the new terms" opens /terms with the agree box); it is `it.fails` until the
 * team decides which one they want.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

describe('a waiting student after new rules are published', () => {
  it.fails('agrees on /terms without sending new photos', async () => {
    const waiting = findUser('u-aarav')!;
    waiting.terms_version = '2026-01-01';
    const { user, router } = renderApp('/pending', { persona: 'student_pending' });

    await user.click(await screen.findByRole('link', { name: 'Agree to the new terms' }));

    expect(router.state.location.pathname).toBe('/terms');
    expect(
      await screen.findByRole('checkbox', { name: /I have read and agree/ }, { timeout: 2000 }),
    ).toBeInTheDocument();
  });
});
