import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { PHOTOS_DELETED_MESSAGE, shortcutUndo } from './verificationModel';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';

autoLoadIdPhotos();

/*
 * ID checks fixes from the five admin raters (22 Dec 2026): the A shortcut is scoped to the panel
 * and can be undone (WCAG 2.1.4), focus follows decisions (2.4.3), no false "all caught up" while
 * loading, searches counted like the API, the deleted-photos message, one session-ended message.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  shortcutUndo.ms = 5000;
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function viewport(width: number) {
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

function track() {
  const patches: string[] = [];
  const lists: URL[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method === 'PATCH' && url.pathname.endsWith('/status')) patches.push(url.pathname);
    if (request.method === 'GET' && url.pathname.endsWith('/admin/users')) lists.push(url);
  });
  return { patches, lists };
}

async function openDesktop() {
  viewport(1440);
  const app = renderApp('/admin/verifications', { persona: 'admin' });
  const heading = await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
  return { ...app, heading };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the A shortcut (WCAG 2.1.4)', () => {
  it('does nothing while focus is outside the review panel (a list row, a button, the page)', async () => {
    shortcutUndo.ms = 0;
    const { patches } = track();
    const { user } = await openDesktop();

    await user.keyboard('a');
    act(() => screen.getByRole('button', { name: 'Select several' }).focus());
    await user.keyboard('a');
    act(() => screen.getByRole('button', { name: /Meera Vora/ }).focus());
    await user.keyboard('ar{ArrowRight}');

    await wait(50);
    expect(patches).toHaveLength(0);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
  });

  it('inside the panel, A waits with an Undo: Undo sends nothing and says so', async () => {
    shortcutUndo.ms = 60_000;
    const { patches } = track();
    const { user, heading } = await openDesktop();
    act(() => heading.focus());

    await user.keyboard('a');
    expect(await screen.findByText('Approving Riya…')).toBeVisible();
    // R does not open a rejection over a waiting approval.
    await user.keyboard('r');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(await screen.findByText('Not approved. Riya is still waiting.')).toBeVisible();
    await wait(50);
    expect(patches).toHaveLength(0);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    expect(screen.getByRole('heading', { level: 2, name: 'Riya Shah' })).toHaveFocus();
  });

  it('without Undo the approval is sent when the wait ends, and focus moves to the next student', async () => {
    shortcutUndo.ms = 80;
    const { patches } = track();
    const { user, heading } = await openDesktop();
    act(() => heading.focus());

    await user.keyboard('a');
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeVisible();
    const next = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(next).toHaveFocus());
    expect(patches).toEqual(['/api/v1/admin/users/u-riya/status']);
  });

  it('rapid A presses during the wait still approve once', async () => {
    // Long enough that all four presses land inside the wait, even on a busy machine.
    shortcutUndo.ms = 1500;
    const { patches } = track();
    const { user, heading } = await openDesktop();
    act(() => heading.focus());

    await user.keyboard('aaaa');
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeVisible();
    await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await wait(150);
    expect(patches).toEqual(['/api/v1/admin/users/u-riya/status']);
  });

  it('picking another student during the wait sends the approval and keeps the one picked', async () => {
    shortcutUndo.ms = 60_000;
    const { patches } = track();
    const { user, heading } = await openDesktop();
    act(() => heading.focus());

    await user.keyboard('a');
    await screen.findByText('Approving Riya…');
    await user.click(screen.getByRole('button', { name: /Diya Joshi/ }));

    expect(await screen.findByText('Approved. Riya will get an email.')).toBeVisible();
    expect(patches).toEqual(['/api/v1/admin/users/u-riya/status']);
    expect(screen.getByRole('heading', { level: 2, name: 'Diya Joshi' })).toBeInTheDocument();
  });

  it('typing "a" in the search box never approves', async () => {
    shortcutUndo.ms = 0;
    const { patches } = track();
    const { user } = await openDesktop();
    await user.type(screen.getByRole('searchbox', { name: 'Search name or email' }), 'aa');
    await wait(50);
    expect(patches).toHaveLength(0);
  });
});

describe('focus after a decision (WCAG 2.4.3)', () => {
  it('after "Approve ID" is clicked, focus is on the next student, not lost to the page', async () => {
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    const next = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(next).toHaveFocus());
  });

  it('a skip link jumps past the 25-row list to the student under review', async () => {
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Skip to the student under review' }));
    expect(screen.getByRole('heading', { level: 2, name: 'Riya Shah' })).toHaveFocus();
  });
});

describe('loading', () => {
  it('never says "No one is waiting" or "all caught up" before the list has loaded', async () => {
    viewport(1440);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(api('/admin/users'), async () => {
        await gate;
        return undefined;
      }),
    );
    renderApp('/admin/verifications', { persona: 'admin' });

    expect(await screen.findByText('Loading students…')).toBeInTheDocument();
    expect(screen.queryByText('No one is waiting right now')).not.toBeInTheDocument();
    expect(screen.queryByText(/all caught up/)).not.toBeInTheDocument();
    release();
    expect(await screen.findByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
  });
});

describe('search (counted like the API)', () => {
  it('an emoji alone is one character: too short, so nothing is sent', async () => {
    const { lists } = track();
    const { user } = await openDesktop();
    const box = screen.getByRole('searchbox', { name: 'Search name or email' });
    expect(box).toHaveAttribute('maxlength', '100');

    await user.type(box, '🏸');
    expect(await screen.findByText('Type at least 2 letters to search.')).toBeVisible();
    await wait(400);
    expect(lists.some((url) => url.searchParams.has('q'))).toBe(false);
  });

  it('a refused search is shown as an error, not as "No students match"', async () => {
    server.use(
      http.get(api('/admin/users'), ({ request }) =>
        new URL(request.url).searchParams.has('q')
          ? HttpResponse.json(
              { error_code: 'VALIDATION_ERROR', message: 'q is too long' },
              { status: 422 },
            )
          : undefined,
      ),
    );
    const { user } = await openDesktop();
    await user.type(screen.getByRole('searchbox', { name: 'Search name or email' }), 'riya');

    expect(await screen.findByText("We couldn't load the students")).toBeVisible();
    expect(screen.queryByText(/No students match/)).not.toBeInTheDocument();
  });
});

describe('approve when the photos changed under you', () => {
  it('photos deleted by another staff member: says so (not "sent new photos") and moves on', async () => {
    const { user } = await openDesktop();
    // Another admin deletes Riya's photos while she is on screen.
    findUser('u-riya')!.id_card_uploaded_at = null;

    await user.click(screen.getByRole('button', { name: 'Approve ID' }));

    expect(await screen.findByText(PHOTOS_DELETED_MESSAGE)).toBeVisible();
    expect(screen.queryByText(/sent new photos/)).not.toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Meera Vora' }),
    ).toBeInTheDocument();
  });
});

describe('session ended mid-approve', () => {
  it('the panel adds no second "Your session has ended" toast of its own', async () => {
    server.use(
      http.patch(api('/admin/users/:id/status'), () =>
        HttpResponse.json(
          { error_code: 'UNAUTHENTICATED', message: 'Not signed in' },
          { status: 401 },
        ),
      ),
    );
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    await wait(200);
    expect(
      screen.queryAllByText('Your session has ended. Please sign in again.').length,
    ).toBeLessThanOrEqual(1);
  });
});

describe('phone decision bar', () => {
  it('is marked as an action bar, so toasts rise above it', async () => {
    viewport(390);
    renderApp('/admin/verifications', { persona: 'admin' });
    const approve = await screen.findByRole('button', { name: 'Approve' });
    expect(approve.closest('[data-action-bar]')).not.toBeNull();
  });

  it('a long unbroken name and email can wrap instead of widening the page', async () => {
    viewport(390);
    findUser('u-riya')!.full_name = 'Venkatanarasimharajuvaripeta'.repeat(3);
    renderApp('/admin/verifications', { persona: 'admin' });
    const heading = await screen.findByRole('heading', { level: 2 });
    expect(heading.className).toMatch(/overflow-wrap:anywhere/);
    const line = within(heading.parentElement!).getByText(/sent .* ago/);
    expect(line).toHaveClass('whitespace-nowrap');
    fireEvent.click(screen.getByRole('button', { name: 'All students' }));
    const students = await screen.findByRole('region', { name: 'Students' });
    expect(await within(students).findByRole('list')).toHaveClass('relative');
  });
});

describe('"N selected" bar (raters 22 Dec 2026, android A6)', () => {
  it('lines up with the page content (20 px, safe-area aware) and lifts toasts above it', async () => {
    viewport(390);
    renderApp('/admin/verifications', { persona: 'admin' });
    fireEvent.click(await screen.findByRole('button', { name: 'Select several' }));
    const bar = (await screen.findByText('0 selected')).closest('[data-action-bar]')!;
    expect(bar).not.toBeNull();
    expect(bar.className).toMatch(/pl-\[max\(1\.25rem,env\(safe-area-inset-left\)\)\]/);
    expect(bar.className).toMatch(/pr-\[max\(1\.25rem,env\(safe-area-inset-right\)\)\]/);
    expect(bar).not.toHaveClass('px-4');
  });
});

describe('offline approve (raters 22 Dec 2026: it spun for ever, then went through later)', () => {
  afterEach(() => {
    vi.spyOn(navigator, 'onLine', 'get').mockRestore();
  });

  it(`says "You're offline" at once, keeps the student, and sends nothing when back online`, async () => {
    const { patches } = track();
    const { user } = await openDesktop();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    server.use(http.patch(api('/admin/users/:id/status'), () => HttpResponse.error()));

    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(
      await screen.findByText("You're offline. Connect to the internet and try again."),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve ID' })).toBeEnabled();
    const tried = patches.length;

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    server.resetHandlers();
    window.dispatchEvent(new Event('online'));
    await wait(200);
    expect(patches).toHaveLength(tried);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });
});
