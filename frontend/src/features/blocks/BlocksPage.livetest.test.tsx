import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, istDateTime } from '@/lib/time';
import { mockNow, mockToday } from '@/mocks/clock';
import { db, resetDb, type DbBlock } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { queryKeys } from '@/lib/api/queryKeys';
import { createTestQueryClient, makeMe, makeSession, renderWithProviders } from '@/test/utils';
import BlocksPage from './BlocksPage';

/*
 * Block courts, live test of #354 (23 Dec 2026): a removal that stopped at a row someone else had
 * removed said "Block removed" while other rows stayed blocked; an edit typed while Save was on
 * its way lost the confirmation and left Save dead.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

function renderPage(queryClient = createTestQueryClient()) {
  const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
  return renderWithProviders(<BlocksPage />, { session: makeSession(me), queryClient });
}

function deletes() {
  const seen: string[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method === 'DELETE' && url.pathname.includes('/admin/blocks/')) {
      seen.push(`${url.pathname.split('/').pop()}?${url.searchParams.get('scope')}`);
    }
  });
  return seen;
}

const REMOVED = 'Block removed. Students can book these times again.';

/** A one-off block on Badminton Courts 1, 2 and 3 tomorrow (one save, so no recurrence group). */
function addThreeCourtBlock(): string[] {
  const day = addDays(mockToday(), 1);
  const ids = ['blk-a', 'blk-b', 'blk-c'];
  ids.forEach((id, index) => {
    const row: DbBlock = {
      id,
      venue_id: index + 1,
      recurrence_group_id: null,
      recurrence: null,
      block_date: day,
      start_time: istDateTime(day, '13:00'),
      end_time: istDateTime(day, '14:00'),
      reason: 'Court repairs',
      created_by_name: 'Sonia Mehta',
      created_at: istDateTime(mockToday(), '08:00'),
    };
    db.blocks.push(row);
  });
  return ids;
}

async function openRemove(user: ReturnType<typeof userEvent.setup>, reason: RegExp) {
  const buttons = await screen.findAllByRole('button', { name: reason });
  await user.click(buttons[0]);
  return screen.findByRole('alertdialog', { name: 'Remove this block?' });
}

describe('Remove block never claims rows it did not remove (staff-2)', () => {
  it('a retry after a failure part way removes the rest instead of stopping at the removed row', async () => {
    const user = userEvent.setup();
    const ids = addThreeCourtBlock();
    let failB = true;
    server.use(
      http.delete(api('/admin/blocks/blk-b'), () => {
        if (!failB) return undefined;
        failB = false;
        return HttpResponse.error();
      }),
    );
    const seen = deletes();
    renderPage();
    const sheet = await openRemove(user, /^Remove block: .*Court repairs$/);

    await user.click(within(sheet).getByRole('button', { name: 'Remove block' }));
    expect(await within(sheet).findByText(/the rest is still blocked/)).toBeInTheDocument();
    expect(screen.queryByText(REMOVED)).not.toBeInTheDocument();
    expect(db.blocks.filter((b) => ids.includes(b.id)).map((b) => b.id)).toEqual([
      'blk-b',
      'blk-c',
    ]);

    await user.click(within(sheet).getByRole('button', { name: 'Remove block' }));
    expect(await screen.findByText(REMOVED)).toBeInTheDocument();
    expect(db.blocks.filter((b) => ids.includes(b.id))).toEqual([]);
    expect(seen).toEqual([
      'blk-a?single',
      'blk-b?single',
      'blk-a?single',
      'blk-b?single',
      'blk-c?single',
    ]);
  });

  it('"Every day" still removes the series when another Admin already removed its next day', async () => {
    const user = userEvent.setup();
    const seen = deletes();
    renderPage();
    const sheet = await openRemove(user, /^Remove block: .*Practice$/);
    // Meanwhile another Admin removes only the next day of the series.
    const now = mockNow().getTime();
    const upcoming = db.blocks
      .filter((b) => b.recurrence_group_id === 'rg-practice' && Date.parse(b.end_time) > now)
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
    const nextDay = upcoming[0].block_date;
    db.blocks = db.blocks.filter(
      (b) => !(b.recurrence_group_id === 'rg-practice' && b.block_date === nextDay),
    );

    await user.click(within(sheet).getByRole('radio', { name: /Every day in this series/ }));
    await user.click(within(sheet).getByRole('button', { name: /^Remove \d+ days$/ }));
    expect(await screen.findByText(REMOVED)).toBeInTheDocument();
    const left = db.blocks.filter(
      (b) => b.recurrence_group_id === 'rg-practice' && Date.parse(b.end_time) > now,
    );
    expect(left).toEqual([]);
    // The missing anchor, then one row still there: not one request per row.
    expect(seen).toHaveLength(2);
    expect(seen.every((d) => d.endsWith('?series'))).toBe(true);
  });

  it('"Every day" on a series someone else already removed says so, after one request', async () => {
    const user = userEvent.setup();
    const seen = deletes();
    renderPage();
    const sheet = await openRemove(user, /^Remove block: .*Practice$/);
    db.blocks = db.blocks.filter((b) => b.recurrence_group_id !== 'rg-practice');

    await user.click(within(sheet).getByRole('radio', { name: /Every day in this series/ }));
    await user.click(within(sheet).getByRole('button', { name: /^Remove \d+ days$/ }));
    expect(await screen.findByText(/already removed/)).toBeInTheDocument();
    expect(screen.queryByText(REMOVED)).not.toBeInTheDocument();
    expect(seen).toHaveLength(1);
  });

  it('says so when everything was already removed, instead of "Block removed"', async () => {
    const user = userEvent.setup();
    const ids = addThreeCourtBlock();
    renderPage();
    const sheet = await openRemove(user, /^Remove block: .*Court repairs$/);
    db.blocks = db.blocks.filter((b) => !ids.includes(b.id));

    await user.click(within(sheet).getByRole('button', { name: 'Remove block' }));
    expect(await screen.findByText(/already removed/)).toBeInTheDocument();
    expect(screen.queryByText(REMOVED)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('offline before anything was removed: the plain offline message, nothing called partial', async () => {
    const user = userEvent.setup();
    const ids = addThreeCourtBlock();
    server.use(http.delete(api('/admin/blocks/:id'), () => HttpResponse.error()));
    renderPage();
    const sheet = await openRemove(user, /^Remove block: .*Court repairs$/);
    await user.click(within(sheet).getByRole('button', { name: 'Remove block' }));
    expect(await within(sheet).findByText(/offline|connection|went wrong/i)).toBeInTheDocument();
    expect(within(sheet).queryByText(/rest is still blocked/)).not.toBeInTheDocument();
    expect(db.blocks.filter((b) => ids.includes(b.id))).toHaveLength(3);
  });

  it('a 404 followed by a real failure is shown as the failure, never as success', async () => {
    const user = userEvent.setup();
    const ids = addThreeCourtBlock();
    server.use(
      http.delete(api('/admin/blocks/blk-b'), () =>
        HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
          { status: 500 },
        ),
      ),
    );
    renderPage();
    const sheet = await openRemove(user, /^Remove block: .*Court repairs$/);
    db.blocks = db.blocks.filter((b) => b.id !== 'blk-a');

    await user.click(within(sheet).getByRole('button', { name: 'Remove block' }));
    expect(await within(sheet).findByText(/Something went wrong|try again/i)).toBeInTheDocument();
    expect(screen.queryByText(REMOVED)).not.toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(db.blocks.filter((b) => ids.includes(b.id)).map((b) => b.id)).toEqual([
      'blk-b',
      'blk-c',
    ]);
  });
});

async function openEdit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
  );
  return screen.findByRole('region', { name: 'Edit block' });
}

describe('Edit block: a change typed while Save is on its way (staff-5)', () => {
  function holdSaves() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const confirms: unknown[] = [];
    let respond: (() => Response | undefined) | null = null;
    server.use(
      http.patch(api('/admin/blocks/:id'), async ({ request }) => {
        const body = (await request.clone().json()) as { confirm?: boolean };
        if (!body.confirm) return undefined;
        confirms.push(body);
        if (confirms.length === 1) await gate;
        return respond ? respond() : undefined;
      }),
    );
    return {
      release: () => release(),
      confirms,
      refuseFirst: () => {
        respond = () => {
          respond = null;
          return HttpResponse.json(
            { error_code: 'SLOT_UNAVAILABLE', message: 'Already blocked.', request_id: 'r1' },
            { status: 409 },
          );
        };
      },
    };
  }

  async function startSave(user: ReturnType<typeof userEvent.setup>) {
    const panel = await openEdit(user);
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Inter-college practice match' },
    });
    const save = within(panel).getByRole('button', { name: 'Save changes' });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    return { panel, save };
  }

  it('the save still confirms and closes the form', async () => {
    const user = userEvent.setup();
    const held = holdSaves();
    renderPage();
    const { panel } = await startSave(user);
    await waitFor(() => expect(held.confirms).toHaveLength(1));
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Inter-college practice match!' },
    });
    held.release();
    expect(await screen.findByText('Block changed.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Edit block' })).not.toBeInTheDocument(),
    );
  });

  it('a double click on Save sends one save', async () => {
    const user = userEvent.setup();
    const held = holdSaves();
    renderPage();
    const panel = await openEdit(user);
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Inter-college practice match' },
    });
    const save = within(panel).getByRole('button', { name: 'Save changes' });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.dblClick(save);
    held.release();
    expect(await screen.findByText('Block changed.')).toBeInTheDocument();
    expect(held.confirms).toHaveLength(1);
  });

  it('a refused save leaves Save working for the next try', async () => {
    const user = userEvent.setup();
    const held = holdSaves();
    held.refuseFirst();
    renderPage();
    const { panel } = await startSave(user);
    await waitFor(() => expect(held.confirms).toHaveLength(1));
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Inter-college practice match!' },
    });
    held.release();
    expect(await within(panel).findByText("The block wasn't changed")).toBeInTheDocument();

    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Inter-college practice final' },
    });
    const save = within(panel).getByRole('button', { name: 'Save changes' });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    expect(await screen.findByText('Block changed.')).toBeInTheDocument();
    expect(held.confirms).toHaveLength(2);
  });
});

describe('New block: a change typed while Save is on its way', () => {
  function holdCreates() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const posts: unknown[] = [];
    server.use(
      http.post(api('/admin/blocks'), async ({ request }) => {
        posts.push(await request.clone().json());
        if (posts.length === 1) await gate;
        return undefined;
      }),
    );
    return { release: () => release(), posts };
  }

  it('the save still confirms and closes the panel', async () => {
    const user = userEvent.setup();
    const held = holdCreates();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '16:00' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:00' } });
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Team training',
    );
    const save = await within(panel).findByRole(
      'button',
      { name: 'Block court' },
      { timeout: 3000 },
    );
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    await waitFor(() => expect(held.posts).toHaveLength(1));

    // Typing while the POST is on its way must not reset the mutation.
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Reason students will see' }), {
      target: { value: 'Team training!' },
    });

    held.release();
    expect(await screen.findByText(/Court blocked/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'New block' })).not.toBeInTheDocument(),
    );
    expect(held.posts).toHaveLength(1);
  });
});

describe('a failed background refresh keeps the blocks (networkMode always)', () => {
  it('shows no load error over the list already on screen', async () => {
    const queryClient = createTestQueryClient();
    renderPage(queryClient);
    const card = await screen.findByRole('button', {
      name: /^Remove block: .*Inter-college practice$/,
    });
    server.use(
      http.get(api('/admin/blocks'), () => HttpResponse.error()),
      http.get(api('/sports'), () => HttpResponse.error()),
    );
    await act(() => queryClient.refetchQueries({ queryKey: queryKeys.admin.all }));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText("We couldn't load the blocks")).not.toBeInTheDocument();
    expect(card).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

/*
 * Raters, 22 Dec 2026 (same gap as AddStaffSheet, EditBlockForm and ConfirmSheet): closing the
 * sheet while the removal was on its way threw away the "part of this block is still blocked"
 * warning, so staff were left with courts half blocked and no message.
 */
describe('Remove block: the sheet cannot be closed while the removal is on its way', () => {
  it('stays open on Keep it and Escape (even in the same tick) and shows the partial failure', async () => {
    const user = userEvent.setup();
    addThreeCourtBlock();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      // blk-a is on its way; blk-b then fails, so the removal stops part way.
      http.delete(api('/admin/blocks/blk-a'), async () => {
        await gate;
        return HttpResponse.json({ deleted_count: 1 });
      }),
      http.delete(api('/admin/blocks/blk-b'), () =>
        HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Boom', request_id: 'r2' },
          { status: 500 },
        ),
      ),
    );
    renderPage();
    const sheet = await openRemove(user, /^Remove block: .*Court repairs$/);
    const removeBtn = within(sheet).getByRole('button', { name: 'Remove block' });
    const keepBtn = within(sheet).getByRole('button', { name: 'Keep it' });

    try {
      act(() => {
        removeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        keepBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      });
      await user.keyboard('{Escape}');
      expect(screen.getByRole('alertdialog', { name: 'Remove this block?' })).toBeVisible();
    } finally {
      release();
    }
    expect(
      await within(sheet).findByText(
        /Part of this block is removed, but the rest is still blocked/,
      ),
    ).toBeVisible();
  });
});
