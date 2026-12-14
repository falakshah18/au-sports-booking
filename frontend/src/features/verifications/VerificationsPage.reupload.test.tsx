import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockToday } from '@/mocks/clock';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import VerificationsPage from './VerificationsPage';

/*
 * #42 decisions on ID checks: whether the student may send new photos after a rejection or a
 * stopped access (H16), the compulsory stop-access reason (R1), and correcting the graduation
 * year (#155) within the onboarding ranges.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
});

function renderIdChecks(persona: PersonaId = 'reception_admin') {
  setPersonaId(persona);
  const userId = PERSONAS.find((p) => p.id === persona)!.userId!;
  const user = userEvent.setup();
  renderRoutes([{ path: '/admin/verifications', element: <VerificationsPage /> }], {
    initialPath: '/admin/verifications',
    session: makeSession(toMe(findUser(userId)!)),
    queryClient: createTestQueryClient(),
  });
  return user;
}

const reviewHeading = (name: string) => screen.findByRole('heading', { level: 2, name });

function captureStatusBody() {
  const bodies: Record<string, unknown>[] = [];
  server.use(
    http.patch(api('/admin/users/:id/status'), async ({ request }) => {
      bodies.push((await request.clone().json()) as Record<string, unknown>);
      return undefined;
    }),
  );
  return bodies;
}

describe('Reject: may the student send new photos? (H16)', () => {
  it('is ticked by default and sends allow_reupload: true', async () => {
    const bodies = captureStatusBody();
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    expect(within(sheet).getByRole('checkbox', { name: /Let Riya send new photos/ })).toBeChecked();
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    await screen.findByText('Rejected. Riya will get an email.');
    expect(bodies[0]).toMatchObject({ status: 'REVOKED', allow_reupload: true });
    expect(findUser('u-riya')!.allow_reupload).toBe(true);
  });

  it('unticked, says the student is asked to visit the sports office and sends false', async () => {
    const bodies = captureStatusBody();
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    await user.click(within(sheet).getByRole('checkbox', { name: /Let Riya send new photos/ }));
    expect(within(sheet).getAllByText(/visit the sports office/).length).toBeGreaterThan(0);
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    await screen.findByText('Rejected. Riya will get an email.');
    expect(bodies[0]).toMatchObject({ allow_reupload: false });
    expect(findUser('u-riya')!.allow_reupload).toBe(false);
  });
});

describe('Revoke access (stop access, #42)', () => {
  async function openRevoke() {
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expiring soon/ }));
    expect(await reviewHeading('Farhan Qureshi')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke access…' }));
    return { user, sheet: screen.getByRole('alertdialog', { name: "Revoke Farhan's access?" }) };
  }

  it('needs a reason (R1): an empty one is refused before anything is sent', async () => {
    const bodies = captureStatusBody();
    const { user, sheet } = await openRevoke();
    await user.click(within(sheet).getByRole('button', { name: 'Revoke access and tell Farhan' }));
    expect(within(sheet).getByText(/Write the reason Farhan will see/)).toBeInTheDocument();
    expect(bodies).toHaveLength(0);
    expect(findUser('u-expiring-1')!.verification_status).toBe('APPROVED');
  });

  it('does not allow new photos by default, and sends the status it saw', async () => {
    const bodies = captureStatusBody();
    const { user, sheet } = await openRevoke();
    const box = within(sheet).getByRole('checkbox', { name: /Let Farhan send new photos/ });
    expect(box).not.toBeChecked();
    expect(within(sheet).getByText(/visit the sports office to talk about it/)).toBeInTheDocument();
    fireEvent.change(within(sheet).getByLabelText(/Reason Farhan will see/), {
      target: { value: 'You have graduated.' },
    });
    await user.click(within(sheet).getByRole('button', { name: 'Revoke access and tell Farhan' }));
    await screen.findByText(/Farhan Qureshi's access was revoked/);
    expect(bodies[0]).toEqual({
      status: 'REVOKED',
      reason_code: 'OTHER',
      reason: 'You have graduated.',
      expected_status: 'APPROVED',
      allow_reupload: false,
    });
    expect(findUser('u-expiring-1')!.allow_reupload).toBe(false);
  });

  it('ticked, lets the student send new photos to ask again', async () => {
    const bodies = captureStatusBody();
    const { user, sheet } = await openRevoke();
    await user.click(within(sheet).getByRole('checkbox', { name: /Let Farhan send new photos/ }));
    expect(within(sheet).getByText(/They can send new ID photos/)).toBeInTheDocument();
    fireEvent.change(within(sheet).getByLabelText(/Reason Farhan will see/), {
      target: { value: 'Your ID card photo is out of date.' },
    });
    await user.click(within(sheet).getByRole('button', { name: 'Revoke access and tell Farhan' }));
    await screen.findByText(/Farhan Qureshi's access was revoked/);
    expect(bodies[0]).toMatchObject({ allow_reupload: true });
  });

  it('is offered for an expired student too', async () => {
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expired/ }));
    expect(await reviewHeading('Vikram Nair')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revoke access…' })).toBeInTheDocument();
  });

  it('a rejected student shows whether they may send new photos', async () => {
    findUser('u-student-rejected')!.allow_reupload = false;
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Rejected/ }));
    expect(await reviewHeading('Rohan Gupta')).toBeInTheDocument();
    expect(screen.getByText(/can’t send new photos and were asked to visit/)).toBeInTheDocument();
  });
});

describe('Correct programme or years (#42, #155)', () => {
  async function openCorrection() {
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expired/ }));
    expect(await reviewHeading('Vikram Nair')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Correct programme or year' }));
    return user;
  }

  it('offers only the admission years the API accepts (no future year)', async () => {
    await openCorrection();
    const select = screen.getByLabelText('Admission year');
    const years = within(select)
      .getAllByRole('option')
      .map((o) => Number((o as HTMLOptionElement).value))
      .filter(Boolean);
    const thisYear = Number(mockToday().slice(0, 4));
    expect(Math.max(...years)).toBe(thisYear);
    expect(Math.min(...years)).toBe(thisYear - 10);
    expect(years).toContain(2022);
  });

  it('corrects the graduation year and sends it, never touching the end date', async () => {
    const bodies: Record<string, unknown>[] = [];
    server.use(
      http.patch(api('/admin/users/:id/verification'), async ({ request }) => {
        bodies.push((await request.clone().json()) as Record<string, unknown>);
        return undefined;
      }),
    );
    const before = findUser('u-student-expired')!.verified_until;
    const user = await openCorrection();
    await user.selectOptions(screen.getByLabelText('Graduation year'), '2027');
    await user.click(screen.getByRole('button', { name: 'Save details' }));
    expect(await screen.findByText("Vikram Nair's details were updated.")).toBeInTheDocument();
    expect(bodies[0]).toMatchObject({ graduation_year: 2027 });
    expect(bodies[0]).not.toHaveProperty('verified_until');
    expect(findUser('u-student-expired')).toMatchObject({
      graduation_year: 2027,
      verified_until: before,
    });
  });

  it('offers graduation years from the chosen admission year on', async () => {
    const user = await openCorrection();
    await user.selectOptions(screen.getByLabelText('Admission year'), '2024');
    const years = within(screen.getByLabelText('Graduation year'))
      .getAllByRole('option')
      .map((o) => Number((o as HTMLOptionElement).value))
      .filter(Boolean);
    expect(Math.min(...years)).toBe(2024);
  });
});
