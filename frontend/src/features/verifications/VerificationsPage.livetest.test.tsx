import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { queryKeys } from '@/lib/api/queryKeys';
import { renderApp } from '@/test/app';
import { shortcutUndo } from './verificationModel';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';

autoLoadIdPhotos();

/*
 * ID checks, live test of #354 (23 Dec 2026): focus that followed a decision kept stealing focus
 * from the search box, Reject… let a waiting A approval through, a date changed during the A wait
 * was ignored, a phone search unmounted its own box, and focus fell to the page after the last
 * student.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  shortcutUndo.ms = 5000;
  vi.unstubAllGlobals();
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
  const patches: Array<{ path: string; body: Record<string, unknown> }> = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method !== 'PATCH' || !url.pathname.endsWith('/status')) return;
    const entry = { path: url.pathname, body: {} as Record<string, unknown> };
    patches.push(entry);
    void request
      .clone()
      .json()
      .then((body: Record<string, unknown>) => {
        entry.body = body;
      });
  });
  return patches;
}

/** Only these students stay in the waiting queue (the others never finished onboarding). */
function onlyWaiting(...ids: string[]) {
  for (const u of db.users) {
    if (u.verification_status === 'PENDING' && !ids.includes(u.id)) u.onboarding_complete = false;
  }
}

async function openDesktop() {
  viewport(1440);
  const app = renderApp('/admin/verifications', { persona: 'admin' });
  const heading = await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
  return { ...app, heading };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('focus after a decision is a one-off (staff-1, staff-9)', () => {
  it('a search typed after a decision keeps focus in the box, and its letters never approve', async () => {
    shortcutUndo.ms = 0;
    const patches = track();
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    const meera = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(meera).toHaveFocus());

    const box = screen.getByRole('searchbox', { name: 'Search name or email' });
    await user.click(box);
    await user.type(box, 'ne');
    await screen.findByRole('heading', { level: 2, name: 'Neha Sharma' });
    await wait(50);
    expect(box).toHaveFocus();
    await user.type(box, 'ha');
    await wait(400);
    expect(patches.map((p) => p.path)).toEqual(['/api/v1/admin/users/u-riya/status']);
    expect(findUser('u-neha')!.verification_status).toBe('PENDING');
    expect(box).toHaveValue('neha');
  });

  it('a refetch that drops the student on screen keeps them open and pulls no focus', async () => {
    const { user, queryClient } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    const meera = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(meera).toHaveFocus());

    const bulk = screen.getByRole('button', { name: 'Select several' });
    act(() => bulk.focus());
    // Someone else decides Meera; the next poll drops her from the list.
    findUser('u-meera')!.verification_status = 'APPROVED';
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.admin.all }));
    await screen.findByText('Someone else already checked this student.');
    await wait(50);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Meera Vora');
    expect(bulk).toHaveFocus();
  });

  it('a step with → still moves focus to the next student', async () => {
    const { user, heading } = await openDesktop();
    act(() => heading.focus());
    await user.keyboard('{ArrowRight}');
    const next = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(next).toHaveFocus());
  });
});

describe('Reject… during the A wait (staff-3)', () => {
  it('cancels the waiting approval: nothing is sent while the reason is picked', async () => {
    shortcutUndo.ms = 400;
    const patches = track();
    const { user, heading } = await openDesktop();
    act(() => heading.focus());
    await user.keyboard('a');
    expect(await screen.findByText('Approving Riya…')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.queryByText('Approving Riya…')).not.toBeInTheDocument();
    await wait(900);
    expect(patches).toHaveLength(0);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('Keep after that leaves the student waiting, and Approve works again', async () => {
    shortcutUndo.ms = 400;
    const patches = track();
    const { user, heading } = await openDesktop();
    act(() => heading.focus());
    await user.keyboard('a');
    await screen.findByText('Approving Riya…');
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    const sheet = await screen.findByRole('alertdialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(sheet).not.toBeInTheDocument());
    await wait(600);
    expect(patches).toHaveLength(0);
    const approve = screen.getByRole('button', { name: 'Approve ID' });
    expect(approve).not.toHaveAttribute('aria-busy', 'true');
    await user.click(approve);
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    expect(patches.map((p) => p.path)).toEqual(['/api/v1/admin/users/u-riya/status']);
  });
});

describe('end date changed during the A wait (staff-8)', () => {
  it('is the date the approval sends', async () => {
    shortcutUndo.ms = 1500;
    const patches = track();
    const { user, heading } = await openDesktop();
    act(() => heading.focus());
    await user.keyboard('a');
    await screen.findByText('Approving Riya…');

    await user.click(screen.getByRole('button', { name: /Change/ }));
    fireEvent.change(screen.getByLabelText('Access lasts until'), {
      target: { value: '2027-03-31' },
    });
    expect(await screen.findByText(/you picked this/)).toBeInTheDocument();

    await screen.findByText('Approved. Riya will get an email.', undefined, { timeout: 3000 });
    await waitFor(() => expect(patches).toHaveLength(1));
    await waitFor(() => expect(patches[0].body.verified_until).toBe('2027-03-31'));
  });
});

describe('phone search with no student on screen (staff-4)', () => {
  it('keeps the search box mounted and focused while the results load', async () => {
    viewport(390);
    onlyWaiting();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(api('/admin/users'), async ({ request }) => {
        if (new URL(request.url).searchParams.has('q')) await gate;
        return undefined;
      }),
    );
    const { user } = renderApp('/admin/verifications', { persona: 'admin' });
    expect(await screen.findByText(/all caught up/)).toBeInTheDocument();

    const box = screen.getByRole('searchbox', { name: 'Search name or email' });
    await user.click(box);
    await user.type(box, 'ri');
    await wait(450);
    expect(box).toBeInTheDocument();
    expect(box).toHaveFocus();
    await user.type(box, 'y');
    release();
    await wait(450);
    expect(box).toBeInTheDocument();
    expect(box).toHaveFocus();
    expect(box).toHaveValue('riy');
  });

  it('a filter chip tapped from that list keeps the list (it does not jump to a student)', async () => {
    viewport(390);
    onlyWaiting();
    const { user } = renderApp('/admin/verifications', { persona: 'admin' });
    expect(await screen.findByText(/all caught up/)).toBeInTheDocument();
    const students = screen.getByRole('region', { name: 'Students' });
    await user.click(within(students).getByRole('button', { name: /Approved/ }));
    expect(await within(students).findByRole('button', { name: /Farhan Qureshi/ })).toBeVisible();
    expect(screen.getByRole('searchbox', { name: 'Search name or email' })).toBeInTheDocument();
  });

  it('the very first load still shows the skeleton, not an empty list', async () => {
    viewport(390);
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
    expect(await screen.findByText('Loading students')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    release();
    expect(await screen.findByRole('heading', { level: 2, name: 'Riya Shah' })).toBeInTheDocument();
  });
});

describe('after the last waiting student (staff-7)', () => {
  it('focus moves to the page heading, not the body', async () => {
    onlyWaiting('u-riya');
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Approve ID' }));
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'ID checks' })).toHaveFocus(),
    );
  });

  it('on a phone too', async () => {
    viewport(390);
    onlyWaiting('u-riya');
    const { user } = renderApp('/admin/verifications', { persona: 'admin' });
    await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'ID checks' })).toHaveFocus(),
    );
  });
});

describe('a failed background refetch keeps what is on screen (networkMode always)', () => {
  it('an empty queue keeps "all caught up", not a load error', async () => {
    viewport(1440);
    onlyWaiting();
    const { queryClient } = renderApp('/admin/verifications', { persona: 'admin' });
    expect((await screen.findAllByText(/all caught up/)).length).toBeGreaterThan(0);
    server.use(http.get(api('/admin/users'), () => HttpResponse.error()));
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.admin.all }));
    await wait(50);
    expect(screen.queryByText("We couldn't load the students")).not.toBeInTheDocument();
    expect(screen.getAllByText(/all caught up/).length).toBeGreaterThan(0);
  });
});

describe('phone held sideways (500 px tall or less: the tabs and the app bar scroll with the page)', () => {
  it('"Select several": the Approve bar joins the page instead of floating 64 px up (staff-11)', async () => {
    viewport(390);
    renderApp('/admin/verifications', { persona: 'admin' });
    fireEvent.click(await screen.findByRole('button', { name: 'Select several' }));
    const bar = (await screen.findByText('0 selected')).closest('[data-action-bar]')!;
    expect(bar).toHaveClass('fixed', '[@media(max-height:500px)]:static');
    // Edge to edge like the page's gutter, notch included, with the words on the content edge.
    expect(bar).toHaveClass(
      '[@media(max-height:500px)]:-ml-[max(1.25rem,env(safe-area-inset-left))]',
      '[@media(max-height:500px)]:-mr-[max(1.25rem,env(safe-area-inset-right))]',
    );
    // No room kept under the list for a bar that is no longer fixed.
    expect(bar.closest('section')).toHaveClass('pb-28', '[@media(max-height:500px)]:pb-0');
  });

  it('the Reject / Approve bar spans the screen and lines up with the photos on a notched phone (staff-15)', async () => {
    viewport(390);
    renderApp('/admin/verifications', { persona: 'admin' });
    const bar = (await screen.findByRole('button', { name: 'Approve' })).closest(
      '[data-action-bar]',
    )!;
    expect(bar).toHaveClass(
      '[@media(max-height:500px)]:static',
      '[@media(max-height:500px)]:-ml-[max(1.25rem,env(safe-area-inset-left))]',
      '[@media(max-height:500px)]:-mr-[max(1.25rem,env(safe-area-inset-right))]',
      'pl-[max(1.25rem,env(safe-area-inset-left))]',
      'pr-[max(1.25rem,env(safe-area-inset-right))]',
    );
    // -mx-5 only matched a 20 px gutter: 27 px short beside a 47 px notch.
    expect(bar.className).not.toMatch(/\[@media\(max-height:500px\)\]:-mx-5/);
  });
});

describe('ID zoom: a portrait photo taller than the box (staff-10)', () => {
  it('starts at its top (auto margins centre only what fits), so none of it is out of reach', async () => {
    const { user, heading } = await openDesktop();
    expect(heading).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Zoom: Front of Riya Shah's ID card/ }));
    const sheet = await screen.findByRole('dialog', { name: "Riya Shah's ID card" });
    const image = within(sheet).getByAltText("Front of Riya Shah's ID card");
    const box = image.parentElement!;
    expect(box).toHaveClass('overflow-auto', 'flex');
    // align-items: center pushed the overflow above the box, where it can't be scrolled to.
    expect(box.className).not.toMatch(/\bitems-center\b|\bjustify-center\b/);
    expect(image).toHaveClass('m-auto', 'w-full');

    await user.click(within(sheet).getByRole('button', { name: 'Zoom in' }));
    expect(image.parentElement).not.toHaveClass('flex');
    expect(image).not.toHaveClass('m-auto');
  });
});
