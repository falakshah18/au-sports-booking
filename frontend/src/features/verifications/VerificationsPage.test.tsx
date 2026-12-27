import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BulkApproveInput } from '@/lib/api/types';
import { addDays, formatShortDate } from '@/lib/time';
import { mockNow, mockToday } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId, type PersonaId } from '@/mocks/personas';
import { addMonths, findUser, toAdminStudent, toMe } from '@/mocks/rules';
import { api, apiError, ensureMockCsrfCookie } from '@/mocks/utils';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import { LATCH_MS } from '@/components/ui/Button';
import { renderApp } from '@/test/app';
import VerificationsPage from './VerificationsPage';
import { shortcutUndo } from './verificationModel';

autoLoadIdPhotos();

/*
 * Mock backend: 7 students waiting, oldest first (Riya Shah 49 h, Meera Vora 30 h, Diya Joshi …).
 * Approved access lasts 6 months (ADR-012), so approving needs no date.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  // The A shortcut's 5 s Undo window is tested in VerificationsPage.raters.test.tsx.
  shortcutUndo.ms = 0;
});
afterEach(() => {
  shortcutUndo.ms = 5000;
});

function setViewport(width: number) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? 0),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function renderIdChecks(persona: PersonaId = 'admin') {
  setPersonaId(persona);
  const userId = PERSONAS.find((p) => p.id === persona)!.userId!;
  const me = toMe(findUser(userId)!);
  const user = userEvent.setup();
  renderRoutes([{ path: '/admin/verifications', element: <VerificationsPage /> }], {
    initialPath: '/admin/verifications',
    session: makeSession(me),
    queryClient: createTestQueryClient(),
  });
  return user;
}

/**
 * The student's name in the review panel. It is focused, as after a decision or a step: the
 * shortcut keys only work while focus is inside the panel (WCAG 2.1.4).
 */
async function reviewHeading(name: string) {
  const heading = await screen.findByRole('heading', { level: 2, name });
  act(() => heading.focus());
  return heading;
}
const panelKey = (key: string) =>
  fireEvent.keyDown(screen.getByRole('heading', { level: 2 }), { key });

describe('ID checks — desktop review (AD03)', () => {
  it('rejects with a one-tap reason that fills the editable message, then opens the next', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    expect(screen.getByText('Student 1 of 7')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Waiting\s*7/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    const box = within(sheet).getByRole('textbox', { name: /Message for Riya/ });
    // Nothing is chosen for the approver: the reason is compulsory (open item 22, 19 Dec 2026).
    expect(box).toHaveValue('');
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    expect(
      within(sheet).getByText('Write a short message for Riya (5 to 300 characters).'),
    ).toBeInTheDocument();

    // One tap fills the box with the sentence Riya reads ...
    await user.click(within(sheet).getByRole('button', { name: "Name doesn't match" }));
    expect(box).toHaveValue(
      "The name on the ID card doesn't match your Ahmedabad University account. Please send photos of your own University ID card.",
    );
    // ... and the box stays editable: what is in it is what is sent.
    fireEvent.change(box, { target: { value: 'Please send both sides of the card.' } });
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));

    expect(await screen.findByText('Rejected. Riya will get an email.')).toBeInTheDocument();
    expect(findUser('u-riya')).toMatchObject({
      verification_status: 'REVOKED',
      // The tapped reason's code stays with its edited text.
      rejection_code: 'NAME_MISMATCH',
      rejection_reason: 'Please send both sides of the card.',
    });
    expect(await reviewHeading('Meera Vora')).toBeInTheDocument();
  });

  it('keyboard: A approves for the usual 6 months and opens the next', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    const sixMonths = addMonths(mockToday(), 6);
    expect(screen.getByText('If approved, access lasts until')).toBeInTheDocument();
    expect(screen.getByText(formatShortDate(sixMonths))).toBeInTheDocument();
    expect(await screen.findByText('(6 months from today)')).toBeInTheDocument();
    expect(screen.queryByText('Not set yet')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Access lasts until/)).not.toBeInTheDocument();

    await user.keyboard('a');

    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    expect(findUser('u-riya')).toMatchObject({
      verification_status: 'APPROVED',
      verified_until: sixMonths,
    });
    expect(await reviewHeading('Meera Vora')).toBeInTheDocument();

    await user.keyboard('{ArrowRight}');
    expect(await reviewHeading('Diya Joshi')).toBeInTheDocument();
  });

  it('lets the approver pick a different last day for one student', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change' }));
    const until = addDays(mockToday(), 45);
    fireEvent.change(screen.getByLabelText(/Access lasts until/), { target: { value: until } });
    expect(screen.getByText('(you picked this)')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));

    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    expect(findUser('u-riya')).toMatchObject({
      verification_status: 'APPROVED',
      verified_until: until,
    });
  });

  it('refuses to approve photos the student replaced after they were opened, and stays on them', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    // Riya re-uploads while the approver is looking at the old photos.
    findUser('u-riya')!.id_card_uploaded_at = new Date().toISOString();

    await user.keyboard('a');

    expect(
      await screen.findByText(
        'This student has sent new photos since you opened them. Please look again.',
      ),
    ).toBeInTheDocument();
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    expect(screen.getByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
  });
});

describe('ID checks — approve with and without a date', () => {
  it('approves without sending a date when the server proposes one, and says who gets the email', async () => {
    setViewport(1440);
    let body: Record<string, unknown> | null = null;
    server.use(
      http.patch(api('/admin/users/:id/status'), async ({ request }) => {
        body = (await request.clone().json()) as Record<string, unknown>;
        return undefined;
      }),
    );
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    expect(await screen.findByText('(6 months from today)')).toBeInTheDocument();
    await user.keyboard('a');
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    // The proposed date is the server's to apply; the stale-click and new-photos guards are
    // always sent (the latter is the upload time of the photos on screen).
    const sent = body as unknown as Record<string, string>;
    expect(Object.keys(sent).sort()).toEqual([
      'expected_id_card_uploaded_at',
      'expected_status',
      'status',
    ]);
    expect(sent).toMatchObject({ status: 'APPROVED', expected_status: 'PENDING' });
    expect(Date.parse(sent.expected_id_card_uploaded_at)).toBe(
      Date.parse(findUser('u-riya')!.id_card_uploaded_at!),
    );
    expect(await reviewHeading('Meera Vora')).toBeInTheDocument();
  });

  it('opens the date field with the error when the API answers VERIFICATION_EXPIRY_REQUIRED', async () => {
    setViewport(1440);
    server.use(
      http.patch(api('/admin/users/:id/status'), () =>
        apiError(400, 'VERIFICATION_EXPIRY_REQUIRED', 'Pick the date.'),
      ),
    );
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    const field = await screen.findByLabelText(/Access lasts until/);
    expect(field).toHaveFocus();
    expect(
      screen.getByText('Pick an expiry date from today to 5 years ahead.'),
    ).toBeInTheDocument();
  });

  it('says "Someone else already checked this student." on a 409 and opens the next one', async () => {
    setViewport(1440);
    server.use(
      http.patch(api('/admin/users/:id/status'), () =>
        apiError(409, 'INVALID_STATUS_TRANSITION', 'changed'),
      ),
    );
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    await user.click(within(sheet).getByRole('button', { name: 'Photo is blurry or too dark' }));
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    expect(
      await screen.findByText('Someone else already checked this student.'),
    ).toBeInTheDocument();
    // The sheet closes and the next student opens (the mock still lists Riya: the 409 was faked).
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('sends reason_code, the previewed reason and expected_status when rejecting', async () => {
    setViewport(1440);
    let body: Record<string, unknown> | null = null;
    server.use(
      http.patch(api('/admin/users/:id/status'), async ({ request }) => {
        body = (await request.clone().json()) as Record<string, unknown>;
        return undefined;
      }),
    );
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    await user.click(
      within(sheet).getByRole('button', { name: 'Not an Ahmedabad University ID card' }),
    );
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    await screen.findByText('Rejected. Riya will get an email.');
    expect(body).toEqual({
      status: 'REVOKED',
      reason_code: 'NOT_AU_ID',
      reason:
        "This doesn't look like an Ahmedabad University ID card. Please send photos of the front and back of your University ID card.",
      expected_status: 'PENDING',
      // H16: ticked by default, so the student may send new photos.
      allow_reupload: true,
      // The photos the reviewer was shown: new ones since are refused, not rejected.
      expected_id_card_uploaded_at: toAdminStudent(findUser('u-riya')!).id_card_uploaded_at,
    });
  });
});

describe('ID checks — a quick double approve or reject', () => {
  function countStatusPatches() {
    const calls: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH' && /\/admin\/users\/[^/]+\/status$/.test(request.url)) {
        calls.push(request.url);
      }
    });
    return calls;
  }
  afterEach(() => server.events.removeAllListeners());

  it('A pressed twice before the page updates approves once and opens the very next student', async () => {
    setViewport(1440);
    const calls = countStatusPatches();
    renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();

    panelKey('a');
    panelKey('a');

    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    expect(await reviewHeading('Meera Vora')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toHaveLength(1);
    expect(
      screen.queryByText('Someone else already checked this student.'),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Meera Vora' })).toBeInTheDocument();
  });

  it('Reject tapped twice before the page updates rejects once', async () => {
    setViewport(1440);
    const calls = countStatusPatches();
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    await user.click(within(sheet).getByRole('button', { name: 'Photo is blurry or too dark' }));
    const button = within(sheet).getByRole('button', { name: 'Reject and tell Riya' });

    fireEvent.click(button);
    fireEvent.click(button);

    expect(await screen.findByText('Rejected. Riya will get an email.')).toBeInTheDocument();
    expect(await reviewHeading('Meera Vora')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls).toHaveLength(1);
    expect(
      screen.queryByText('Someone else already checked this student.'),
    ).not.toBeInTheDocument();
  });
});

describe('ID checks — a long waiting queue (more than one page)', () => {
  /** 20 more waiting students, all sent after the seeded 7: 27 in all, so page 2 has 2. */
  function seedLongQueue() {
    const aarav = findUser('u-aarav')!;
    const sent = Date.parse(aarav.id_card_uploaded_at!);
    for (let i = 1; i <= 20; i += 1) {
      db.users.push({
        ...aarav,
        id: `u-extra-${i}`,
        full_name: `Extra Student ${String(i).padStart(2, '0')}`,
        email: `extra.${i}@ahduni.edu.in`,
        id_card_uploaded_at: new Date(sent + i * 60_000).toISOString(),
      });
    }
  }

  it('numbers students across pages ("Student 26 of 27")', async () => {
    setViewport(1440);
    seedLongQueue();
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    expect(screen.getByText('Student 1 of 27')).toBeInTheDocument();
    const pager = screen.getByRole('navigation', { name: 'Pages of students' });
    await user.click(within(pager).getByRole('button', { name: 'Next' }));
    expect(await reviewHeading('Extra Student 19')).toBeInTheDocument();
    expect(screen.getByText('Student 26 of 27')).toBeInTheDocument();
  });

  it('opens the last page that still has students once page 2 is emptied', async () => {
    setViewport(1440);
    seedLongQueue();
    renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Pages of students' })).getByRole('button', {
        name: 'Next',
      }),
    );
    expect(await reviewHeading('Extra Student 19')).toBeInTheDocument();
    panelKey('a');
    expect(await reviewHeading('Extra Student 20')).toBeInTheDocument();
    panelKey('a');

    // Page 2 is empty now: page 1 (25 students) opens instead of an empty page.
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    expect(await screen.findByText('Student 1 of 25')).toBeInTheDocument();
    expect(
      screen.queryByText('Someone else already checked this student.'),
    ).not.toBeInTheDocument();
  });

  it('keeps the student open, without "someone else", when they only moved to the previous page', async () => {
    setViewport(1440);
    seedLongQueue();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderIdChecks();
      expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
      fireEvent.click(
        within(screen.getByRole('navigation', { name: 'Pages of students' })).getByRole('button', {
          name: 'Next',
        }),
      );
      expect(await reviewHeading('Extra Student 19')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /^Extra Student 19/ }));

      // Another approver decides the oldest student: everyone moves up one place, so Extra
      // Student 19 is now the last one on page 1. Nobody decided about them.
      Object.assign(findUser('u-riya')!, {
        verification_status: 'APPROVED',
        verified_until: addDays(mockToday(), 180),
      });
      await vi.advanceTimersByTimeAsync(31_000); // the waiting queue refetches every 30 s

      expect(await screen.findByText('Now on another page')).toBeInTheDocument();
      await vi.advanceTimersByTimeAsync(500);
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Extra Student 19');
      expect(
        screen.queryByText('Someone else already checked this student.'),
      ).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('still says "someone else" when the student was decided elsewhere', async () => {
    setViewport(1440);
    seedLongQueue();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderIdChecks();
      expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
      Object.assign(findUser('u-riya')!, {
        verification_status: 'APPROVED',
        verified_until: addDays(mockToday(), 180),
      });
      await vi.advanceTimersByTimeAsync(31_000);

      expect(
        await screen.findByText('Someone else already checked this student.'),
      ).toBeInTheDocument();
      // They stay open, with nothing to decide, until the approver moves on.
      expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Riya Shah');
      expect(screen.queryByRole('button', { name: 'Approve ID' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Next student waiting' }));
      expect(await reviewHeading('Meera Vora')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ID checks — attacks that must hold', () => {
  it('a real stale click (approved elsewhere, list not refreshed yet) says so once and opens the next', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    // Another approver approves Riya; this page still shows her.
    Object.assign(findUser('u-riya')!, {
      verification_status: 'APPROVED',
      verified_until: addDays(mockToday(), 30),
    });
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));

    expect(
      await screen.findByText('Someone else already checked this student.'),
    ).toBeInTheDocument();
    expect(await reviewHeading('Meera Vora')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getAllByText('Someone else already checked this student.')).toHaveLength(1);
    // Our approval was not applied on top of theirs.
    expect(findUser('u-riya')!.verified_until).toBe(addDays(mockToday(), 30));
  });

  it('a past or too-far end date comes back as the date-field error, not a generic toast', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText(/Access lasts until/), {
      target: { value: addDays(mockToday(), -1) },
    });
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(
      await screen.findByText('Pick an expiry date from today to 5 years ahead.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/Access lasts until/)).toHaveFocus();
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');

    // More than 5 years (60 months) ahead is refused the same way (13 Dec 2026).
    fireEvent.change(screen.getByLabelText(/Access lasts until/), {
      target: { value: addDays(addMonths(mockToday(), 60), 1) },
    });
    // Past Button's double-tap latch (LATCH_MS), as a person fixing the field would be.
    await new Promise((resolve) => setTimeout(resolve, LATCH_MS + 50));
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(
      await screen.findByText('Pick an expiry date from today to 5 years ahead.'),
    ).toBeInTheDocument();
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  it('shows a rejection message with markup as plain text', async () => {
    setViewport(1440);
    findUser('u-student-rejected')!.rejection_reason = '<img src=x onerror=alert(1)> Retake it.';
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Rejected/ }));
    expect(await reviewHeading('Rohan Gupta')).toBeInTheDocument();
    expect(
      screen.getByText(/Rohan was told: “<img src=x onerror=alert\(1\)> Retake it\.”/),
    ).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('names a student with no Google name yet by their University email', async () => {
    setViewport(1440);
    Object.assign(findUser('u-riya')!, { full_name: null });
    renderIdChecks();
    expect(await reviewHeading(findUser('u-riya')!.email)).toBeInTheDocument();
  });
});

describe('ID checks — approve several at once (AM06)', () => {
  it('puts the exact count on the button and approves only the ticked students', async () => {
    setViewport(1440);
    let body: BulkApproveInput | null = null;
    server.use(
      http.post(api('/admin/users/bulk-approve'), async ({ request }) => {
        body = (await request.clone().json()) as typeof body;
        return undefined;
      }),
    );
    const user = renderIdChecks();
    await user.click(await screen.findByRole('button', { name: 'Select several' }));
    expect(screen.getByRole('heading', { name: 'Select students' })).toBeInTheDocument();
    expect(
      screen.getByText(/Only tick students whose photos you have looked at/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve 0 students' })).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: 'Select Riya Shah' }));
    expect(screen.getByRole('button', { name: 'Approve 1 student' })).toBeEnabled();
    await user.click(screen.getByRole('checkbox', { name: 'Select Meera Vora' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Aarav Patel' }));
    expect(screen.getByText('3 selected')).toBeInTheDocument();

    const until = addMonths(mockToday(), 6);
    expect(screen.getByText(/Everyone you approve can book until/)).toHaveTextContent(
      `Everyone you approve can book until ${formatShortDate(until)} (6 months from today)`,
    );
    expect(screen.queryByLabelText(/Access lasts until/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Approve 3 students' }));

    expect(await screen.findByText('Approved 3 students')).toBeInTheDocument();
    // #41: no date (everyone gets 6 months) and, for each student, the photos' upload time.
    const sent = body as unknown as BulkApproveInput;
    expect(sent.verified_until).toBeNull();
    expect(sent.students.map((s) => s.user_id).sort()).toEqual(['u-aarav', 'u-meera', 'u-riya']);
    for (const s of sent.students) {
      expect(Date.parse(s.expected_id_card_uploaded_at)).toBe(
        Date.parse(findUser(s.user_id)!.id_card_uploaded_at!),
      );
    }
    const approved = db.users.filter(
      (u) => u.verification_status === 'APPROVED' && u.verified_until === until,
    );
    expect(approved.map((u) => u.id).sort()).toEqual(['u-aarav', 'u-meera', 'u-riya']);
    await waitFor(() => expect(screen.getByText('Student 1 of 4')).toBeInTheDocument());
  });

  it('says nobody was approved when everyone ticked was already decided', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    await user.click(await screen.findByRole('button', { name: 'Select several' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Riya Shah' }));
    // Someone else rejects her after she was ticked.
    findUser('u-riya')!.verification_status = 'REVOKED';

    await user.click(screen.getByRole('button', { name: 'Approve 1 student' }));

    expect(
      await screen.findByText('Nobody was approved: they were already decided.'),
    ).toBeInTheDocument();
  });

  it('skips only a student whose photos changed after they were looked at; the rest are approved', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    await user.click(await screen.findByRole('button', { name: 'Select several' }));
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    const button = screen.getByRole('button', { name: /^Approve \d+ students$/ });
    const total = Number(/\d+/.exec(button.textContent ?? '')?.[0]);
    expect(total).toBeGreaterThan(2);
    // Meera re-uploads after the approver ticked her.
    findUser('u-meera')!.id_card_uploaded_at = new Date().toISOString();

    await user.click(button);

    expect(await screen.findByText(`Approved ${total - 1} students`)).toBeInTheDocument();
    expect(
      screen.getByText(
        'Meera Vora sent new photos after you looked, so they were not approved. Tap the name and look at the front and back before ticking again.',
      ),
    ).toBeInTheDocument();
    expect(findUser('u-meera')!.verification_status).toBe('PENDING');
    expect(findUser('u-riya')!.verification_status).toBe('APPROVED');
    // Unticked: a second press must not approve photos that were never on screen.
    expect(screen.getByRole('checkbox', { name: 'Select Meera Vora' })).not.toBeChecked();
  });
});

describe('ID checks — list, paging and the waiting-queue header', () => {
  it('takes the header from waiting_count / oldest_waiting_since, whatever the filter', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    expect(screen.getByText(/^7 students waiting/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Approved/ }));
    await screen.findByRole('navigation', { name: 'Pages of students' });
    expect(screen.getByText(/^7 students waiting/)).toBeInTheDocument();
  });

  it('pages through a long list with the total from the API', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Approved/ }));
    const pager = await screen.findByRole('navigation', { name: 'Pages of students' });
    const total = db.users.filter(
      (u) =>
        u.role === 'student' &&
        u.verification_status === 'APPROVED' &&
        u.verified_until !== null &&
        u.verified_until >= mockToday(),
    ).length;
    expect(within(pager).getByText(`1–25 of ${total}`)).toBeInTheDocument();
    // Off but focusable (aria-disabled): the page button that reaches the end keeps focus.
    expect(within(pager).getByRole('button', { name: 'Previous' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(
      screen.getByRole('button', { name: new RegExp(`^Approved\\s*${total}`) }),
    ).toBeInTheDocument();

    await user.click(within(pager).getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(`26–50 of ${total}`)).toBeInTheDocument();
  });

  it('shows what a rejected student was told, from rejection.message', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Rejected/ }));
    expect(await reviewHeading('Rohan Gupta')).toBeInTheDocument();
    expect(
      screen.getByText(/Rohan was told: “The photo is blurry or too dark/),
    ).toBeInTheDocument();
  });

  it('says an empty result once on desktop, in the panel beside the list', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.type(screen.getByRole('searchbox', { name: 'Search name or email' }), 'zzz');
    // Wait for the search to settle, so the list is neither loading nor holding stale rows.
    await waitFor(() => expect(screen.queryByText('Loading students')).not.toBeInTheDocument());
    const list = screen.getByRole('region', { name: 'Students' });
    // The panel says it once; the list column stays quiet, or the page reads as two problems.
    expect(within(list).queryByText(/No students/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/^No students match your search\.?$/)).toHaveLength(1);
    expect(
      screen.getAllByText(/^Check the spelling, or search by University email\.?$/),
    ).toHaveLength(1);
  });

  it('does not send a one-letter search (the API needs 2), and says so', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.type(screen.getByRole('searchbox', { name: 'Search name or email' }), 'm');
    expect(screen.getByText('Type at least 2 letters to search.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
    await user.type(screen.getByRole('searchbox', { name: 'Search name or email' }), 'ee');
    expect(await reviewHeading('Meera Vora')).toBeInTheDocument();
    expect(screen.queryByText('Type at least 2 letters to search.')).not.toBeInTheDocument();
  });
});

describe('ID checks — other statuses', () => {
  it('extends an expired student; an Admin can also delete ID photos', async () => {
    setViewport(1440);
    // Vikram agreed to the rules before his first photos: any agreement on file is enough for
    // the desk (product owner, 19 Dec 2026), so nothing new is needed after his access ended.
    const agreed = findUser('u-student-expired')!.terms_accepted_at;
    expect(agreed).not.toBeNull();
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expired/ }));
    expect(await reviewHeading('Vikram Nair')).toBeInTheDocument();
    // An Admin can do everything but the Booking rules page.
    expect(screen.getByRole('button', { name: 'Delete ID photos…' })).toBeInTheDocument();

    const dateAction = () =>
      screen.getByRole('button', { name: /^(Extend access|Change end date|Set end date)$/ });
    await user.click(dateAction());
    expect(screen.getByLabelText('Last day this student can book')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(dateAction()).toHaveFocus();

    await user.click(dateAction());
    const dateInput = screen.getByLabelText('Last day this student can book');
    expect(dateInput).toHaveFocus();
    const until = addDays(mockToday(), 90);
    fireEvent.change(dateInput, { target: { value: until } });
    await user.click(screen.getByRole('button', { name: 'Save date' }));
    expect(await screen.findByText(/Vikram Nair can book until/)).toBeInTheDocument();
    expect(findUser('u-student-expired')).toMatchObject({
      verification_status: 'APPROVED',
      verified_until: until,
    });
    // A renewal keeps the agreement on file as it was.
    expect(findUser('u-student-expired')!.terms_accepted_at).toBe(agreed);
    // The student left the expired queue, so focus moves to the page, not <body>.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'ID checks' })).toHaveFocus());
  });

  it('keeps the inline end-date editor open if Cancel is clicked while saving (even same tick)', async () => {
    setViewport(1440);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.patch(api('/admin/users/:id/verification'), async () => {
        await gate;
        return HttpResponse.json(
          { error_code: 'SERVER_ERROR', message: 'boom', request_id: 'r-date' },
          { status: 500 },
        );
      }),
    );
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expired/ }));
    expect(await reviewHeading('Vikram Nair')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: /^(Extend access|Change end date|Set end date)$/ }),
    );
    const dateInput = screen.getByLabelText('Last day this student can book');
    fireEvent.change(dateInput, { target: { value: addDays(mockToday(), 90) } });
    const save = screen.getByRole('button', { name: 'Save date' });
    const cancel = screen.getByRole('button', { name: 'Cancel' });

    act(() => {
      save.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      cancel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(screen.getByLabelText('Last day this student can book')).toBeVisible();
    release();
    expect(
      await screen.findByText(/Something went wrong on our side\. Please try again\./),
    ).toBeVisible();
  });

  it('Extend access is refused while the expired student has no agreement on file', async () => {
    setViewport(1440);
    findUser('u-student-expired')!.terms_accepted_at = null;
    findUser('u-student-expired')!.terms_version = null;
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expired/ }));
    expect(await reviewHeading('Vikram Nair')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Extend access' }));
    fireEvent.change(screen.getByLabelText('Last day this student can book'), {
      target: { value: addDays(mockToday(), 90) },
    });
    await user.click(screen.getByRole('button', { name: 'Save date' }));

    expect(
      await screen.findByText(/hasn't agreed to the terms and conditions yet/),
    ).toBeInTheDocument();
    expect(findUser('u-student-expired')).toMatchObject({ verification_status: 'EXPIRED' });
  });

  it('revoking says bookings are cancelled and emailed, then revokes', async () => {
    setViewport(1440);
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expiring soon/ }));
    expect(await reviewHeading('Farhan Qureshi')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke access…' }));
    const sheet = screen.getByRole('alertdialog', { name: "Revoke Farhan's access?" });
    expect(
      within(sheet).getByText(/Every booking of theirs that hasn't ended yet is cancelled/),
    ).toBeInTheDocument();
    expect(within(sheet).getByText(/an email about the cancelled bookings/)).toBeInTheDocument();
    fireEvent.change(within(sheet).getByLabelText(/Reason Farhan will see/), {
      target: { value: 'You have graduated.' },
    });
    await user.click(within(sheet).getByRole('button', { name: 'Revoke access and tell Farhan' }));
    expect(
      await screen.findByText(
        // Raters, 22 Dec 2026: no claim about bookings (the API gives no count; the confirm said).
        "Farhan Qureshi's access was revoked and we've emailed them why.",
      ),
    ).toBeInTheDocument();
    expect(findUser('u-expiring-1')).toMatchObject({ verification_status: 'REVOKED' });
  });

  it('Super admin can delete ID photos after a confirm that names the consequence', async () => {
    setViewport(1440);
    const user = renderIdChecks('super_admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expiring soon/ }));
    expect(await reviewHeading('Farhan Qureshi')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete ID photos…' }));
    const sheet = screen.getByRole('alertdialog', { name: "Delete Farhan's ID photos?" });
    expect(within(sheet).getByText(/goes back to waiting/)).toHaveTextContent(
      'Farhan goes back to waiting: their access end date and photo consent are cleared, and they have to send new ID photos before booking again.',
    );
    expect(within(sheet).getByText(/hasn't ended yet is cancelled/)).toHaveTextContent(
      /Farhan gets an email about it\./,
    );
    await user.click(within(sheet).getByRole('button', { name: 'Delete photos and end access' }));
    expect(
      await screen.findByText(
        "Farhan Qureshi's ID photos were deleted. They need to send new photos before booking again.",
      ),
    ).toBeInTheDocument();
    expect(findUser('u-expiring-1')).toMatchObject({
      id_card_uploaded_at: null,
      onboarding_complete: false,
      verification_status: 'PENDING',
      verified_until: null,
      id_card_consent_at: null,
    });
  });

  it('deleting an expired student\'s photos keeps them expired (no "end access")', async () => {
    setViewport(1440);
    const user = renderIdChecks('super_admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expired/ }));
    expect(await reviewHeading('Vikram Nair')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete ID photos…' }));
    const sheet = screen.getByRole('alertdialog', { name: "Delete Vikram's ID photos?" });
    expect(
      within(sheet).getByText(/Vikram stays expired and still can't book/),
    ).toBeInTheDocument();
    expect(within(sheet).queryByText(/goes back to waiting/)).not.toBeInTheDocument();
    expect(within(sheet).queryByText(/hasn't ended yet is cancelled/)).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole('button', { name: 'Delete photos' }));
    expect(await screen.findByText("Vikram Nair's ID photos were deleted.")).toBeInTheDocument();
    expect(findUser('u-student-expired')).toMatchObject({
      verification_status: 'EXPIRED',
      id_card_uploaded_at: null,
    });
  });

  it('shows the empty state when nobody is waiting', async () => {
    for (const u of db.users)
      if (u.verification_status === 'PENDING') u.onboarding_complete = false;
    renderIdChecks();
    expect(await screen.findByText("No IDs waiting — you're all caught up")).toBeInTheDocument();
  });

  it('keeps the empty-state words off the edge of their box (22 Dec 2026)', async () => {
    // The whole app, so the staff layout gives the page its AU Native surface.
    setViewport(1440);
    for (const u of db.users)
      if (u.verification_status === 'PENDING') u.onboarding_complete = false;
    renderApp('/admin/verifications', { persona: 'admin' });
    const title = await screen.findByText("No IDs waiting — you're all caught up");
    const box = title.closest('.border-line')!;
    const state = box.firstElementChild!;
    // Padding on both sides, and no second rule under the box's own top border.
    expect(state).toHaveClass('px-5');
    expect(state).not.toHaveClass('border-t');
  });
});

describe('ID checks — the reject message', () => {
  it('does not count invisible characters towards the 5-character minimum', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    fireEvent.change(within(sheet).getByLabelText(/Message for Riya/), {
      target: { value: '\u200b\u200c\u200d\u2060\u202e\u200b' },
    });
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));

    expect(
      within(sheet).getByText('Write a short message for Riya (5 to 300 characters).'),
    ).toBeInTheDocument();
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });
});

describe('ID checks — what the review shows (Dec 14 feedback)', () => {
  it('shows the name, email and photos, without a checklist or programme/year', async () => {
    setViewport(1440);
    renderIdChecks();
    const heading = await reviewHeading('Riya Shah');
    const panel = heading.closest('section')!;
    expect(within(panel).getByText(new RegExp(findUser('u-riya')!.email))).toBeInTheDocument();
    expect(screen.queryByText(/Check these 3 things/i)).not.toBeInTheDocument();
    expect(panel).not.toHaveTextContent(/programme|admission|year\b|BTech/i);
  });

  it('mobile: the email is under the name, and there is no checklist', async () => {
    renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    expect(screen.getByText(new RegExp(findUser('u-riya')!.email))).toBeInTheDocument();
    expect(screen.queryByText(/Check these 3 things/i)).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/programme|admission year/i);
  });
});

describe('ID checks — the ID card photos (22 Dec 2026)', () => {
  it.each([
    ['phone', 375],
    ['desktop', 1440],
  ])(
    '%s: both sides side by side in portrait frames, with no Front/Back switch',
    async (_, width) => {
      setViewport(width);
      renderIdChecks();
      expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
      const front = screen.getByAltText("Front of Riya Shah's ID card");
      const back = screen.getByAltText("Back of Riya Shah's ID card");
      for (const image of [front, back]) {
        expect(image.closest('figure')?.firstElementChild).toHaveClass('aspect-[54/85.6]');
      }
      // The two frames share one two-column row.
      expect(front.closest('figure')?.parentElement).toBe(back.closest('figure')?.parentElement);
      expect(front.closest('figure')?.parentElement).toHaveClass('grid-cols-2');
      expect(screen.queryByRole('radio', { name: 'Front' })).not.toBeInTheDocument();
      expect(screen.queryByRole('radio', { name: 'Back' })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Which side' })).not.toBeInTheDocument();
    },
  );

  it('Zoom on the back opens the big view on the back, and it closes with Escape', async () => {
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: "Zoom: Back of Riya Shah's ID card" }));
    const sheet = await screen.findByRole('dialog', { name: "Riya Shah's ID card" });
    expect(within(sheet).getByRole('radio', { name: 'Back' })).toBeChecked();
    expect(within(sheet).getByAltText("Back of Riya Shah's ID card")).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: "Riya Shah's ID card" })).not.toBeInTheDocument(),
    );
  });
});

describe('ID checks — selecting several offers only Approve (no bulk reject, 18 Dec 2026)', () => {
  function captureBulkRequests() {
    const urls: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method !== 'GET') urls.push(new URL(request.url).pathname);
    });
    return urls;
  }
  afterEach(() => server.events.removeAllListeners());

  it('with several students ticked there is Approve and nothing to reject them together', async () => {
    setViewport(1440);
    const urls = captureBulkRequests();
    const user = renderIdChecks();
    await user.click(await screen.findByRole('button', { name: 'Select several' }));
    const panel = screen.getByRole('region', { name: 'Select students' });
    expect(within(panel).queryByRole('button', { name: /reject/i })).not.toBeInTheDocument();
    // Each row shows the email, so the approver can tell students apart.
    expect(within(panel).getByText(findUser('u-riya')!.email)).toBeInTheDocument();
    expect(panel).not.toHaveTextContent(/Check these 3 things|programme|admission/i);
    expect(screen.getByRole('button', { name: 'Approve 0 students' })).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: 'Select Riya Shah' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Meera Vora' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByText('7 selected')).toBeInTheDocument();

    // The only decision on offer is Approve: no Reject button, no reject sheet, nothing to send.
    expect(screen.queryByRole('button', { name: /^Reject(?!ed)/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve 7 students' })).toBeEnabled();
    expect(urls.filter((url) => url.includes('reject'))).toEqual([]);
  });

  it('a tick can be taken back, Select all becomes Clear all, and a name opens the photos to look at', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    await user.click(await screen.findByRole('button', { name: 'Select several' }));
    const riya = screen.getByRole('checkbox', { name: 'Select Riya Shah' });
    await user.click(riya);
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(riya);
    expect(screen.getByText('0 selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve 0 students' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Select all' }));
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(screen.getByText('0 selected')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Riya Shah.*see photos/ }));
    expect(await screen.findByRole('dialog')).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('Approve decides only the ticked students and sends nothing else', async () => {
    setViewport(1440);
    const bodies: BulkApproveInput[] = [];
    server.use(
      http.post(api('/admin/users/bulk-approve'), async ({ request }) => {
        bodies.push((await request.clone().json()) as BulkApproveInput);
        return undefined;
      }),
    );
    const user = renderIdChecks();
    await user.click(await screen.findByRole('button', { name: 'Select several' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Riya Shah' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Meera Vora' }));
    await user.click(screen.getByRole('button', { name: 'Approve 2 students' }));

    expect(await screen.findByText('Approved 2 students')).toBeVisible();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].students.map((s) => s.user_id)).toEqual(['u-riya', 'u-meera']);
    expect(findUser('u-riya')!.verification_status).toBe('APPROVED');
    expect(findUser('u-meera')!.verification_status).toBe('APPROVED');
    expect(findUser('u-diya')!.verification_status).toBe('PENDING');
    expect(db.users.filter((u) => u.verification_status === 'REVOKED')).toHaveLength(1);
  });

  it('mobile: Select several shows Approve only, too', async () => {
    const user = renderIdChecks();
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: 'Select several' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Aarav Patel' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Kabir Mehta' }));
    expect(screen.getByRole('button', { name: 'Approve 2 students' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /^Reject(?!ed)/ })).not.toBeInTheDocument();
  });

  it('rejecting is still one student at a time, from the review panel', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    expect(within(sheet).getByRole('button', { name: 'Reject and tell Riya' })).toBeEnabled();
    await user.click(within(sheet).getByRole('button', { name: 'Photo is blurry or too dark' }));
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
    await waitFor(() => expect(findUser('u-riya')!.verification_status).toBe('REVOKED'));
    expect(findUser('u-meera')!.verification_status).toBe('PENDING');
  });
});

describe('ID checks — one-off end dates stay within 60 months (#88, decided 13 Dec 2026)', () => {
  const OUT_OF_RANGE = 'Pick an expiry date from today to 5 years ahead.';
  afterEach(() => server.events.removeAllListeners());

  function trackPatches() {
    const sent: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH') sent.push(new URL(request.url).pathname);
    });
    return sent;
  }

  it('Extend access offers today to 60 months and refuses a later day without calling the API', async () => {
    setViewport(1440);
    findUser('u-student-expired')!.terms_accepted_at = mockNow().toISOString();
    const sent = trackPatches();
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expired/ }));
    expect(await reviewHeading('Vikram Nair')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Extend access' }));
    const field = screen.getByLabelText('Last day this student can book');
    const last = addMonths(mockToday(), 60);
    expect(field).toHaveAttribute('min', mockToday());
    expect(field).toHaveAttribute('max', last);

    fireEvent.change(field, { target: { value: addDays(last, 1) } });
    await user.click(screen.getByRole('button', { name: 'Save date' }));
    expect(await screen.findByText(OUT_OF_RANGE)).toBeInTheDocument();
    expect(sent).toEqual([]);
    expect(findUser('u-student-expired')).toMatchObject({ verification_status: 'EXPIRED' });

    fireEvent.change(field, { target: { value: last } });
    // Past Button's double-tap latch (LATCH_MS), as a person fixing the field would be.
    await new Promise((resolve) => setTimeout(resolve, LATCH_MS + 50));
    await user.click(screen.getByRole('button', { name: 'Save date' }));
    expect(await screen.findByText(/Vikram Nair can book until/)).toBeInTheDocument();
    expect(findUser('u-student-expired')).toMatchObject({
      verification_status: 'APPROVED',
      verified_until: last,
    });
  });

  it('approving with a picked day after 60 months shows the error at the field and sends nothing', async () => {
    setViewport(1440);
    const sent = trackPatches();
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change' }));
    const field = screen.getByLabelText(/Access lasts until/);
    expect(field).toHaveAttribute('max', addMonths(mockToday(), 60));
    fireEvent.change(field, { target: { value: addDays(addMonths(mockToday(), 60), 1) } });
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));

    expect(await screen.findByText(OUT_OF_RANGE)).toBeInTheDocument();
    expect(screen.getByLabelText(/Access lasts until/)).toHaveFocus();
    expect(sent).toEqual([]);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    expect(screen.getByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
  });

  it('approving with exactly 60 months ahead goes through', async () => {
    setViewport(1440);
    const user = renderIdChecks();
    expect(await reviewHeading('Riya Shah')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change' }));
    const last = addMonths(mockToday(), 60);
    fireEvent.change(screen.getByLabelText(/Access lasts until/), { target: { value: last } });
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    expect(findUser('u-riya')).toMatchObject({
      verification_status: 'APPROVED',
      verified_until: last,
    });
  });
});

describe('ID checks — a double-click sends one request (browser-found)', () => {
  afterEach(() => server.events.removeAllListeners());

  function track(method: string) {
    const sent: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === method) sent.push(new URL(request.url).pathname);
    });
    return sent;
  }

  it('Delete ID photos: a double-click on the confirm deletes once', async () => {
    setViewport(1440);
    const sent = track('DELETE');
    const user = renderIdChecks('super_admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expiring soon/ }));
    expect(await reviewHeading('Farhan Qureshi')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete ID photos…' }));
    const sheet = screen.getByRole('alertdialog', { name: "Delete Farhan's ID photos?" });
    const confirm = within(sheet).getByRole('button', { name: 'Delete photos and end access' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText(/Farhan Qureshi's ID photos were deleted/)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it('Revoke access: a double-click revokes once', async () => {
    setViewport(1440);
    const sent = track('PATCH');
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expiring soon/ }));
    expect(await reviewHeading('Farhan Qureshi')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke access…' }));
    const sheet = screen.getByRole('alertdialog', { name: "Revoke Farhan's access?" });
    fireEvent.change(within(sheet).getByLabelText(/Reason Farhan will see/), {
      target: { value: 'You have graduated.' },
    });
    const confirm = within(sheet).getByRole('button', { name: 'Revoke access and tell Farhan' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText(/Farhan Qureshi's access was revoked/)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });

  it('Save date: a double-click saves once', async () => {
    setViewport(1440);
    findUser('u-student-expired')!.terms_accepted_at = mockNow().toISOString();
    const sent = track('PATCH');
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expired/ }));
    expect(await reviewHeading('Vikram Nair')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Extend access' }));
    fireEvent.change(screen.getByLabelText('Last day this student can book'), {
      target: { value: addDays(mockToday(), 30) },
    });
    const save = screen.getByRole('button', { name: 'Save date' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(await screen.findByText(/Vikram Nair can book until/)).toBeInTheDocument();
    expect(sent).toHaveLength(1);
  });
});

/*
 * Raters, 22 Dec 2026: the same mid-write gap as AddStaffSheet and ConfirmSheet, on the ID checks
 * screens. Closing the sheet or the panel while the write was on its way threw the answer away.
 */
describe('ID checks — the sheets cannot be closed while a write is on its way', () => {
  // A held request is let go after each test, so one failing assertion cannot stall the next test.
  const held: Array<() => void> = [];
  afterEach(() => {
    held.splice(0).forEach((release) => release());
  });
  const heldGate = () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    held.push(release);
    return { gate, release: () => release() };
  };

  it('Reject: Escape cannot close the sheet while the rejection is on its way', async () => {
    setViewport(1440);
    const { gate, release } = heldGate();
    server.use(
      http.patch(api('/admin/users/:id/status'), async () => {
        await gate;
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'boom', request_id: 'r1' },
          { status: 500 },
        );
      }),
    );
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
    fireEvent.change(within(sheet).getByRole('textbox', { name: /Message for Riya/ }), {
      target: { value: 'Photo is too blurry to read.' },
    });
    const rejectBtn = within(sheet).getByRole('button', { name: 'Reject and tell Riya' });

    fireEvent.click(rejectBtn);
    await user.keyboard('{Escape}');
    expect(sheet).toBeVisible();
    // The shared mutation is rejecting, so Approve ID must not spin as if it were approving.
    expect(screen.getByRole('button', { name: 'Approve ID' })).not.toHaveAttribute(
      'aria-busy',
      'true',
    );

    release();
    await waitFor(() => expect(rejectBtn).not.toHaveAttribute('aria-busy', 'true'));
  });

  it('Revoke access: stays open on Keep access and Escape (even in the same tick)', async () => {
    setViewport(1440);
    const { gate, release } = heldGate();
    server.use(
      http.patch(api('/admin/users/:id/status'), async () => {
        await gate;
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'boom', request_id: 'r1' },
          { status: 500 },
        );
      }),
    );
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expiring soon/ }));
    expect(await reviewHeading('Farhan Qureshi')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke access…' }));
    const sheet = screen.getByRole('alertdialog', { name: "Revoke Farhan's access?" });
    fireEvent.change(within(sheet).getByLabelText(/Reason Farhan will see/), {
      target: { value: 'You have graduated.' },
    });
    const confirm = within(sheet).getByRole('button', { name: 'Revoke access and tell Farhan' });
    const keep = within(sheet).getByRole('button', { name: 'Keep access' });

    act(() => {
      confirm.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      keep.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await user.keyboard('{Escape}');
    expect(sheet).toBeVisible();

    release();
    expect(await within(sheet).findByRole('alert')).toBeVisible();
  });

  it('Delete ID photos: stays open on Keep photos and Escape (even in the same tick)', async () => {
    setViewport(1440);
    const { gate, release } = heldGate();
    server.use(
      http.delete(api('/admin/users/:id/id-card'), async () => {
        await gate;
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'boom', request_id: 'r1' },
          { status: 500 },
        );
      }),
    );
    const user = renderIdChecks('super_admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: /^Expiring soon/ }));
    expect(await reviewHeading('Farhan Qureshi')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete ID photos…' }));
    const sheet = screen.getByRole('alertdialog', { name: "Delete Farhan's ID photos?" });
    const confirm = within(sheet).getByRole('button', { name: 'Delete photos and end access' });
    const keep = within(sheet).getByRole('button', { name: 'Keep photos' });

    act(() => {
      confirm.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      keep.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await user.keyboard('{Escape}');
    expect(sheet).toBeVisible();

    release();
    expect(await within(sheet).findByRole('alert')).toBeVisible();
  });

  it('Select several: Stop selecting cannot unmount the panel while the approval is on its way', async () => {
    setViewport(1440);
    const { gate, release } = heldGate();
    server.use(
      http.post(api('/admin/users/bulk-approve'), async () => {
        await gate;
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'boom', request_id: 'r1' },
          { status: 500 },
        );
      }),
    );
    const user = renderIdChecks('admin');
    await reviewHeading('Riya Shah');
    await user.click(screen.getByRole('button', { name: 'Select several' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Select Riya Shah' }));
    const approve = screen.getByRole('button', { name: 'Approve 1 student' });
    const stop = screen.getByRole('button', { name: 'Stop selecting' });

    act(() => {
      approve.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      stop.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(screen.getByRole('heading', { name: 'Select students' })).toBeVisible();

    release();
    expect(await screen.findByText(/boom/)).toBeVisible();
  });
});
