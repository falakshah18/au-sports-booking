import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays, istDateTime } from '@/lib/time';
import { mockNow, mockToday } from '@/mocks/clock';
import { db, resetDb, type DbBlock } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { clearViewport, PHONE, setViewport } from '@/test/a11y';
import { createTestQueryClient, makeMe, makeSession, renderWithProviders } from '@/test/utils';
import BlocksPage from './BlocksPage';

/*
 * Block courts, review of #354 round 3: "Show past blocks" said there were none when the request
 * failed (staff-r2-2); an edit of a block on several courts that failed part way said "The block
 * wasn't changed" (staff-r2-3); the card of a series day moved on its own removed or changed the
 * whole series (staff-r2-5, already on main).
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

function requests(method: string) {
  const seen: string[] = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method === method && url.pathname.includes('/admin/blocks/')) {
      seen.push(`${url.pathname.split('/').pop()}?${url.searchParams.get('scope')}`);
    }
  });
  return seen;
}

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

const isPast = (request: Request) => new URL(request.url).searchParams.has('to_date');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('"Show past blocks" when the past blocks do not load (staff-r2-2)', () => {
  function failPast(kind: 'server' | 'network') {
    let fail = true;
    server.use(
      http.get(api('/admin/blocks'), ({ request }) => {
        if (!isPast(request) || !fail) return undefined;
        return kind === 'network'
          ? HttpResponse.error()
          : HttpResponse.json(
              { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
              { status: 500 },
            );
      }),
    );
    return { heal: () => (fail = false) };
  }

  it.each(['server', 'network'] as const)(
    'a %s failure says so instead of "No blocks in the last 30 days."',
    async (kind) => {
      const user = userEvent.setup();
      failPast(kind);
      renderPage();
      await user.click(await screen.findByRole('button', { name: /Show past blocks/ }));
      const past = screen.getByRole('region', { name: 'Past 30 days' });
      expect(await within(past).findByText("We couldn't load past blocks")).toBeInTheDocument();
      expect(screen.queryByText('No blocks in the last 30 days.')).not.toBeInTheDocument();
      expect(within(past).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    },
  );

  it('Try again that works shows the past blocks and puts focus on their heading', async () => {
    const user = userEvent.setup();
    const { heal } = failPast('network');
    renderPage();
    await user.click(await screen.findByRole('button', { name: /Show past blocks/ }));
    const past = screen.getByRole('region', { name: 'Past 30 days' });
    const retry = await within(past).findByRole('button', { name: 'Try again' });
    heal();
    await user.click(retry);
    await waitFor(() =>
      expect(within(past).queryByText("We couldn't load past blocks")).not.toBeInTheDocument(),
    );
    expect(within(past).getAllByRole('listitem').length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Past 30 days' })).toHaveFocus(),
    );
  });

  it('Try again that fails again says so and keeps the notice and focus', async () => {
    const user = userEvent.setup();
    failPast('network');
    renderPage();
    await user.click(await screen.findByRole('button', { name: /Show past blocks/ }));
    const past = screen.getByRole('region', { name: 'Past 30 days' });
    const retry = await within(past).findByRole('button', { name: 'Try again' });
    await user.click(retry);
    expect(await within(past).findByText(/Still couldn't load/)).toBeInTheDocument();
    expect(within(past).getByText("We couldn't load past blocks")).toBeInTheDocument();
    expect(retry).toHaveFocus();
  });

  it('a slow Try again that fails too: the notice stays while it runs, then says so', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(api('/admin/blocks'), async ({ request }) => {
        if (!isPast(request)) return undefined;
        await delay(150);
        return HttpResponse.error();
      }),
    );
    renderPage();
    await user.click(await screen.findByRole('button', { name: /Show past blocks/ }));
    const past = screen.getByRole('region', { name: 'Past 30 days' });
    const retry = await within(past).findByRole('button', { name: 'Try again' });
    await user.click(retry);
    expect(within(past).getByText("We couldn't load past blocks")).toBeInTheDocument();
    expect(await within(past).findByText(/Still couldn't load/)).toBeInTheDocument();
    expect(retry).toHaveFocus();
  });

  it('"Show past blocks" itself hands focus to the section it opens', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /Show past blocks/ }));
    expect(screen.getByRole('heading', { name: 'Past 30 days' })).toHaveFocus();
  });

  it('a failed background refresh keeps the past blocks on screen', async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    renderPage(queryClient);
    await user.click(await screen.findByRole('button', { name: /Show past blocks/ }));
    const past = screen.getByRole('region', { name: 'Past 30 days' });
    await waitFor(() => expect(within(past).getAllByRole('listitem').length).toBeGreaterThan(0));
    failPast('network');
    await act(() => queryClient.refetchQueries());
    await wait(50);
    expect(within(past).getAllByRole('listitem').length).toBeGreaterThan(0);
    expect(within(past).queryByText("We couldn't load past blocks")).not.toBeInTheDocument();
  });
});

describe('an edit that fails part way says what changed (staff-r2-3)', () => {
  async function editReason(user: ReturnType<typeof userEvent.setup>, value: string) {
    await user.click(await screen.findByRole('button', { name: /^Edit block: .*Court repairs$/ }));
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value },
    });
    const save = within(panel).getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    return panel;
  }

  it('a refusal on the second court: names what changed and what did not', async () => {
    const user = userEvent.setup();
    addThreeCourtBlock();
    server.use(
      http.patch(api('/admin/blocks/blk-b'), async ({ request }) => {
        const body = (await request.clone().json()) as { confirm?: boolean };
        if (!body.confirm) return undefined;
        return HttpResponse.json(
          { error_code: 'SLOT_UNAVAILABLE', message: 'Already blocked.', request_id: 'r1' },
          { status: 409 },
        );
      }),
    );
    renderPage();
    const panel = await editReason(user, 'Court repairs and painting');
    const alert = await within(panel).findByRole('alert');
    expect(alert).toHaveTextContent('Only part of the block was changed');
    expect(alert).toHaveTextContent('Changed on Court 1.');
    expect(alert).toHaveTextContent('Not changed on Court 2 and Court 3');
    expect(alert).not.toHaveTextContent("The block wasn't changed");
    expect(db.blocks.find((b) => b.id === 'blk-a')!.reason).toBe('Court repairs and painting');
    expect(db.blocks.find((b) => b.id === 'blk-b')!.reason).toBe('Court repairs');
    expect(screen.queryByText('Block changed.')).not.toBeInTheDocument();
  });

  it('the connection drops on the second court: says that one may or may not have changed', async () => {
    const user = userEvent.setup();
    addThreeCourtBlock();
    server.use(
      http.patch(api('/admin/blocks/blk-b'), async ({ request }) => {
        const body = (await request.clone().json()) as { confirm?: boolean };
        return body.confirm ? HttpResponse.error() : undefined;
      }),
    );
    renderPage();
    const panel = await editReason(user, 'Court repairs and painting');
    const alert = await within(panel).findByRole('alert');
    expect(alert).toHaveTextContent('Only part of the block was changed');
    expect(alert).toHaveTextContent('Changed on Court 1.');
    expect(alert).toHaveTextContent(/Court 2 may not have changed/);
    expect(alert).toHaveTextContent('Not changed on Court 3');
  });

  it('a retry after it finishes the rest and confirms', async () => {
    const user = userEvent.setup();
    addThreeCourtBlock();
    let refuse = true;
    server.use(
      http.patch(api('/admin/blocks/blk-b'), async ({ request }) => {
        const body = (await request.clone().json()) as { confirm?: boolean };
        if (!body.confirm || !refuse) return undefined;
        refuse = false;
        return HttpResponse.error();
      }),
    );
    renderPage();
    const panel = await editReason(user, 'Court repairs and painting');
    await within(panel).findByText('Only part of the block was changed');
    const save = within(panel).getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    expect(await screen.findByText('Block changed.')).toBeInTheDocument();
    for (const id of ['blk-a', 'blk-b', 'blk-c']) {
      expect(db.blocks.find((b) => b.id === id)!.reason).toBe('Court repairs and painting');
    }
  });

  it('a refusal on the first court is still "The block wasn\'t changed"', async () => {
    const user = userEvent.setup();
    addThreeCourtBlock();
    server.use(
      http.patch(api('/admin/blocks/blk-a'), async ({ request }) => {
        const body = (await request.clone().json()) as { confirm?: boolean };
        if (!body.confirm) return undefined;
        return HttpResponse.json(
          { error_code: 'SLOT_UNAVAILABLE', message: 'Already blocked.', request_id: 'r1' },
          { status: 409 },
        );
      }),
    );
    renderPage();
    const panel = await editReason(user, 'Court repairs and painting');
    expect(await within(panel).findByText("The block wasn't changed")).toBeInTheDocument();
    expect(db.blocks.find((b) => b.id === 'blk-a')!.reason).toBe('Court repairs');
  });
});

describe('the card of a series day moved on its own (staff-r2-5)', () => {
  /** Moves the next day of the seed series "Practice" (Courts 1 and 2) to 7-8 PM on its own. */
  function moveNextPracticeDay() {
    const now = mockNow().getTime();
    const series = db.blocks
      .filter((b) => b.recurrence_group_id === 'rg-practice' && Date.parse(b.end_time) > now)
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
    const day = series[0].block_date;
    const moved = series.filter((b) => b.block_date === day);
    for (const b of moved) {
      b.start_time = istDateTime(day, '19:00');
      b.end_time = istDateTime(day, '20:00');
    }
    const rest = series.filter((b) => b.block_date !== day).map((b) => b.id);
    return { moved: moved.map((b) => b.id), rest };
  }

  const isMovedCard = (name: string) => /Practice$/.test(name) && !name.includes('Every');

  it('"Remove block" removes that day only; the rest of the series stays', async () => {
    const user = userEvent.setup();
    const { moved, rest } = moveNextPracticeDay();
    const seen = requests('DELETE');
    renderPage();
    const buttons = await screen.findAllByRole('button', { name: /^Remove block: .*Practice$/ });
    const button = buttons.find((b) => isMovedCard(b.getAttribute('aria-label') ?? ''))!;
    await user.click(button);
    const sheet = await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    await user.click(within(sheet).getByRole('button', { name: 'Remove block' }));
    expect(
      await screen.findByText('Block removed. Students can book these times again.'),
    ).toBeInTheDocument();
    expect(db.blocks.filter((b) => moved.includes(b.id))).toEqual([]);
    expect(db.blocks.filter((b) => rest.includes(b.id)).map((b) => b.id)).toEqual(rest);
    expect(seen.every((s) => s.endsWith('?single'))).toBe(true);
    expect(seen).toHaveLength(moved.length);
  });

  it('an edit changes that day only', async () => {
    const user = userEvent.setup();
    const { moved, rest } = moveNextPracticeDay();
    const seen = requests('PATCH');
    renderPage();
    const buttons = await screen.findAllByRole('button', { name: /^Edit block: .*Practice$/ });
    await user.click(buttons.find((b) => isMovedCard(b.getAttribute('aria-label') ?? ''))!);
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Practice (late)' },
    });
    const save = within(panel).getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    // The moved day is today 7-8 PM: a booking there may be cancelled too.
    expect(await screen.findByText(/^Block changed\./)).toBeInTheDocument();
    for (const id of moved) {
      expect(db.blocks.find((b) => b.id === id)!.reason).toBe('Practice (late)');
    }
    for (const id of rest) expect(db.blocks.find((b) => b.id === id)!.reason).toBe('Practice');
    expect(seen.every((s) => s.endsWith('?single'))).toBe(true);
  });
  /** Days the API removes or changes for "Every day": every row of the series not ended yet. */
  function seriesDays() {
    const now = mockNow().getTime();
    return new Set(
      db.blocks
        .filter((b) => b.recurrence_group_id === 'rg-practice' && Date.parse(b.end_time) > now)
        .map((b) => b.block_date),
    ).size;
  }
  // Round 5: the whole of a split series is a choice of its own, on every card of it.
  const wholeSeries = (days: number, elsewhere: number) =>
    `The whole series (${days} days, including ${elsewhere} on other cards)`;

  it('"The whole series" on the main card counts the moved day, as the API removes it too (round 3b)', async () => {
    const user = userEvent.setup();
    const { moved, rest } = moveNextPracticeDay();
    const days = seriesDays();
    renderPage();
    const [main] = await screen.findAllByRole('button', {
      name: /^Remove block: Every .*Practice$/,
    });
    await user.click(main);
    const sheet = await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    await user.click(within(sheet).getByRole('radio', { name: wholeSeries(days, 1) }));
    await user.click(within(sheet).getByRole('button', { name: `Remove ${days} days` }));
    expect(
      await screen.findByText('Block removed. Students can book these times again.'),
    ).toBeInTheDocument();
    // What the button said is what went: the moved day as well.
    expect(db.blocks.filter((b) => [...moved, ...rest].includes(b.id))).toEqual([]);
  });

  it('the edit panel gives "The whole series" the same count, and starts on the card’s own days (round 5)', async () => {
    const user = userEvent.setup();
    moveNextPracticeDay();
    const days = seriesDays();
    renderPage();
    const [main] = await screen.findAllByRole('button', { name: /^Edit block: Every .*Practice$/ });
    await user.click(main);
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    expect(within(panel).getByRole('radio', { name: wholeSeries(days, 1) })).not.toBeChecked();
    expect(
      within(panel).getByRole('radio', { name: `Every day on this card (${days - 1} days)` }),
    ).toBeChecked();
  });

  it('the moved day’s card offers the whole series too, and removes all of it (round 5)', async () => {
    const user = userEvent.setup();
    const { moved, rest } = moveNextPracticeDay();
    const days = seriesDays();
    renderPage();
    const buttons = await screen.findAllByRole('button', { name: /^Remove block: .*Practice$/ });
    await user.click(buttons.find((b) => isMovedCard(b.getAttribute('aria-label') ?? ''))!);
    const sheet = await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    await user.click(within(sheet).getByRole('radio', { name: wholeSeries(days, days - 1) }));
    await user.click(within(sheet).getByRole('button', { name: `Remove ${days} days` }));
    expect(
      await screen.findByText('Block removed. Students can book these times again.'),
    ).toBeInTheDocument();
    expect(db.blocks.filter((b) => [...moved, ...rest].includes(b.id))).toEqual([]);
  });

  it('"Every day" still removes the moved day when someone removed the rest meanwhile (round 3b)', async () => {
    const user = userEvent.setup();
    const { moved, rest } = moveNextPracticeDay();
    renderPage();
    const [main] = await screen.findAllByRole('button', {
      name: /^Remove block: Every .*Practice$/,
    });
    await user.click(main);
    const sheet = await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    // Another Admin removes every day of this card; the day moved on its own is left.
    db.blocks = db.blocks.filter((b) => !rest.includes(b.id));
    await user.click(within(sheet).getByRole('radio', { name: /^The whole series/ }));
    await user.click(within(sheet).getByRole('button', { name: /^Remove \d+ days$/ }));
    expect(
      await screen.findByText('Block removed. Students can book these times again.'),
    ).toBeInTheDocument();
    expect(db.blocks.filter((b) => moved.includes(b.id))).toEqual([]);
  });

  /** Round 4 (staff-r3-2): the next two days of "Practice" moved to 7-8 PM, each on its own. */
  function moveTwoPracticeDays() {
    const now = mockNow().getTime();
    const series = db.blocks
      .filter((b) => b.recurrence_group_id === 'rg-practice' && Date.parse(b.end_time) > now)
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
    const days = [...new Set(series.map((b) => b.block_date))].slice(0, 2);
    const moved = series.filter((b) => days.includes(b.block_date));
    for (const b of moved) {
      b.start_time = istDateTime(b.block_date, '19:00');
      b.end_time = istDateTime(b.block_date, '20:00');
    }
    const rest = series.filter((b) => !days.includes(b.block_date));
    return { moved: moved.map((b) => b.id), rest: rest.map((b) => b.id) };
  }
  const movedCard = (name: string) => /^.+: Every .*7:00 – 8:00 PM, Practice$/.test(name);

  it('two days moved to the same time: "Every day" edits those two days only (round 4)', async () => {
    const user = userEvent.setup();
    const { moved, rest } = moveTwoPracticeDays();
    const ends = new Map(db.blocks.map((b) => [b.id, b.end_time]));
    renderPage();
    const edits = await screen.findAllByRole('button', { name: /^Edit block: / });
    await user.click(edits.find((b) => movedCard(b.getAttribute('aria-label') ?? ''))!);
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    expect(
      within(panel).getByRole('radio', { name: 'Every day on this card (2 days)' }),
    ).toBeChecked();
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '20:30' } });
    const save = await within(panel).findByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    expect(await screen.findByText(/^Block changed\./)).toBeInTheDocument();
    for (const id of moved) {
      expect(db.blocks.find((b) => b.id === id)!.end_time).toMatch(/T20:30/);
    }
    // The rest of the series keeps its own end, and nothing else was cancelled for it.
    for (const id of rest) expect(db.blocks.find((b) => b.id === id)!.end_time).toBe(ends.get(id));
  });

  it('two days moved to the same time: "Every day" removes those two days only (round 4)', async () => {
    const user = userEvent.setup();
    const { moved, rest } = moveTwoPracticeDays();
    renderPage();
    const removes = await screen.findAllByRole('button', { name: /^Remove block: / });
    await user.click(removes.find((b) => movedCard(b.getAttribute('aria-label') ?? ''))!);
    const sheet = await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    await user.click(within(sheet).getByRole('radio', { name: 'Every day on this card (2 days)' }));
    await user.click(within(sheet).getByRole('button', { name: 'Remove 2 days' }));
    expect(
      await screen.findByText('Block removed. Students can book these times again.'),
    ).toBeInTheDocument();
    expect(db.blocks.filter((b) => moved.includes(b.id))).toEqual([]);
    expect(db.blocks.filter((b) => rest.includes(b.id)).map((b) => b.id)).toEqual(rest);
  });

  it('two moved days, one refused: the message names each court by its day (round 4)', async () => {
    const user = userEvent.setup();
    const { moved } = moveTwoPracticeDays();
    const second = db.blocks
      .filter((b) => moved.includes(b.id))
      .sort(
        (a, b) => Date.parse(a.start_time) - Date.parse(b.start_time) || a.venue_id - b.venue_id,
      )
      .at(-1)!;
    server.use(
      http.patch(api(`/admin/blocks/${second.id}`), async ({ request }) => {
        const body = (await request.clone().json()) as { confirm?: boolean };
        if (!body.confirm) return undefined;
        return HttpResponse.json(
          { error_code: 'SLOT_UNAVAILABLE', message: 'Already blocked.', request_id: 'r1' },
          { status: 409 },
        );
      }),
    );
    renderPage();
    const edits = await screen.findAllByRole('button', { name: /^Edit block: / });
    await user.click(edits.find((b) => movedCard(b.getAttribute('aria-label') ?? ''))!);
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Practice (late)' },
    });
    const save = within(panel).getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    const alert = await within(panel).findByRole('alert');
    expect(alert).toHaveTextContent('Only part of the block was changed');
    // "Court 2 (Fri 1 Jan)", never "Changed on Court 1 … Not changed on Court 1".
    expect(alert).toHaveTextContent(/Not changed on Court \d \(\w{3} \d{1,2} \w{3}\)/);
  });

  it('both cards: their own days, or the whole series counting the other card’s days (round 5)', async () => {
    const user = userEvent.setup();
    moveTwoPracticeDays();
    const days = seriesDays();
    renderPage();
    const removes = await screen.findAllByRole('button', { name: /^Remove block: Every / });
    await user.click(removes.find((b) => !movedCard(b.getAttribute('aria-label') ?? ''))!);
    let sheet = await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    expect(
      within(sheet)
        .getAllByRole('radio')
        .map((r) => r.getAttribute('aria-label') ?? r.closest('label')?.textContent),
    ).toEqual([
      expect.stringMatching(/^Only /),
      `Every day on this card (${days - 2} days)`,
      `The whole series (${days} days, including 2 on other cards)`,
    ]);
    await user.click(within(sheet).getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await user.click(removes.find((b) => movedCard(b.getAttribute('aria-label') ?? ''))!);
    sheet = await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    expect(
      within(sheet).getByRole('radio', {
        name: `The whole series (${days} days, including ${days - 2} on other cards)`,
      }),
    ).toBeInTheDocument();
    expect(within(sheet).queryByText(/changed on/)).toBeNull();
  });

  it('a series with no day changed on its own keeps the plain count', async () => {
    const user = userEvent.setup();
    const days = seriesDays();
    renderPage();
    const [main] = await screen.findAllByRole('button', {
      name: /^Remove block: Every .*Practice$/,
    });
    await user.click(main);
    const sheet = await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    await user.click(
      within(sheet).getByRole('radio', { name: `Every day in this series (${days} days)` }),
    );
    expect(within(sheet).getByRole('button', { name: `Remove ${days} days` })).toBeInTheDocument();
  });
});

describe('Save in the edit panel closes it (round 3: focus)', () => {
  it('focus moves to "Coming up", not <body>, when the card it came from was redrawn', async () => {
    const user = userEvent.setup();
    addThreeCourtBlock();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /^Edit block: .*Court repairs$/ }));
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Court repairs and painting' },
    });
    const save = within(panel).getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    expect(await screen.findByText(/^Block changed\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Edit block' })).toBeNull());
    expect(screen.getByRole('heading', { name: 'Coming up' })).toHaveFocus();
  });
});

describe('New block while it overlaps another block (round 3b; pages.md, components.md)', () => {
  afterEach(() => clearViewport());

  function creates() {
    const seen: string[] = [];
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (request.method === 'POST' && url.pathname.endsWith('/admin/blocks')) seen.push('POST');
    });
    return seen;
  }

  it('the panel: Save is off and a tap sends nothing', async () => {
    const user = userEvent.setup();
    const posts = creates();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    // Badminton Courts 1–2 have the repeating "Practice" block 6–7 PM today.
    await user.click(await within(panel).findByRole('button', { name: 'Badminton Court 1' }));
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '18:30' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '19:30' } });
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    const save = await within(panel).findByRole(
      'button',
      { name: 'Overlaps the “Practice” block' },
      { timeout: 3000 },
    );
    expect(save).toHaveAttribute('aria-disabled', 'true');
    await user.click(save);
    await wait(50);
    expect(posts).toEqual([]);
    expect(within(panel).queryByText("The block wasn't saved")).not.toBeInTheDocument();
    expect(save).toHaveFocus();
  });

  it('the phone wizard: the same', async () => {
    setViewport(PHONE);
    const user = userEvent.setup();
    const posts = creates();
    renderPage();
    await user.click(await screen.findByRole('button', { name: /new block/i }));
    const dialog = await screen.findByRole('dialog', { name: 'New block' });
    await user.click(await within(dialog).findByRole('button', { name: 'Badminton Court 1' }));
    await user.click(within(dialog).getByRole('button', { name: 'Next: when' }));
    fireEvent.change(await within(dialog).findByLabelText('Starts'), {
      target: { value: '18:30' },
    });
    fireEvent.change(within(dialog).getByLabelText('Ends'), { target: { value: '19:30' } });
    await user.click(within(dialog).getByRole('button', { name: 'Next: reason & check' }));
    await user.type(
      await within(dialog).findByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    const save = await within(dialog).findByRole(
      'button',
      { name: 'Overlaps the “Practice” block' },
      { timeout: 3000 },
    );
    expect(save).toHaveAttribute('aria-disabled', 'true');
    await user.click(save);
    await wait(50);
    expect(posts).toEqual([]);
    expect(within(dialog).queryByText("The block wasn't saved")).not.toBeInTheDocument();
  });

  it('once the time no longer overlaps, Save works again', async () => {
    const user = userEvent.setup();
    const posts = creates();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    await user.click(await within(panel).findByRole('button', { name: 'Badminton Court 1' }));
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '18:30' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '19:30' } });
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    await within(panel).findByRole(
      'button',
      { name: 'Overlaps the “Practice” block' },
      { timeout: 3000 },
    );
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '19:00' } });
    const save = await within(panel).findByRole(
      'button',
      { name: /^Block (court|& cancel)/ },
      { timeout: 3000 },
    );
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    expect(await screen.findByText(/^Court blocked\./)).toBeInTheDocument();
    expect(posts).toEqual(['POST']);
  });
});

describe('Escape in a sheet over the desktop panel (round 4, staff-r3-5)', () => {
  it('closes the Remove sheet only: the New block panel and its draft stay', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching camp',
    );
    await user.click(
      (await screen.findAllByRole('button', { name: /^Remove block: .*Practice$/ }))[0],
    );
    await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const still = screen.getByRole('region', { name: 'New block' });
    expect(within(still).getByRole('textbox', { name: 'Reason students will see' })).toHaveValue(
      'Coaching camp',
    );
  });

  it('closes the Remove sheet only: the Edit panel and its change stay', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Inter-college final' },
    });
    await user.click(
      (await screen.findAllByRole('button', { name: /^Remove block: .*Practice$/ }))[0],
    );
    await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(
      within(screen.getByRole('region', { name: 'Edit block' })).getByLabelText(
        'Reason students will see',
      ),
    ).toHaveValue('Inter-college final');
  });

  it('Escape with no sheet open still closes the panel', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    await screen.findByRole('region', { name: 'Edit block' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Edit block' })).toBeNull());
  });
});

describe('Edit on one block, then on another (round 4, staff-r3-9)', () => {
  async function editAThenB(user: ReturnType<typeof userEvent.setup>) {
    addThreeCourtBlock();
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    await screen.findByRole('region', { name: 'Edit block' });
    const b = await screen.findByRole('button', { name: /^Edit block: .*Court repairs$/ });
    await user.click(b);
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    await waitFor(() =>
      expect(within(panel).getByLabelText('Reason students will see')).toHaveValue('Court repairs'),
    );
    return { panel, b };
  }

  it('Cancel on B puts focus back on B’s Edit, not A’s', async () => {
    const user = userEvent.setup();
    const { panel, b } = await editAThenB(user);
    await user.click(within(panel).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Edit block' })).toBeNull());
    expect(b).toHaveFocus();
  });

  it('Save on B (its card redrawn) puts focus on "Coming up", not A’s Edit', async () => {
    const user = userEvent.setup();
    const { panel } = await editAThenB(user);
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Court repairs and painting' },
    });
    const save = within(panel).getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    expect(await screen.findByText(/^Block changed\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Edit block' })).toBeNull());
    expect(screen.getByRole('heading', { name: 'Coming up' })).toHaveFocus();
  });
});

describe('a clash check that failed, checked again on its own (round 4: automatic refetches)', () => {
  it('New block: the failure stays while it runs, never the previous times’ check', async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    renderPage(queryClient);
    const panel = await screen.findByRole('region', { name: 'New block' });
    await user.click(await within(panel).findByRole('button', { name: 'Badminton Court 1' }));
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '19:00' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '20:00' } });
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    const save = await within(panel).findByRole(
      'button',
      { name: /^Block (court|& cancel)/ },
      { timeout: 3000 },
    );
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    server.use(
      http.post(api('/admin/blocks/preview'), async () => {
        await delay(200);
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
          { status: 500 },
        );
      }),
    );
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '20:30' } });
    const alert = await within(panel).findByRole('alert', undefined, { timeout: 3000 });
    const text = alert.textContent ?? '';
    // Back online / back to the tab: TanStack checks the failed times again on its own.
    void queryClient.refetchQueries({ type: 'active' });
    for (const at of [40, 120]) {
      await wait(at === 40 ? 40 : 80);
      expect(within(panel).getByRole('alert')).toHaveTextContent(text);
      expect(within(panel).getByRole('button', { name: /^Block|^Save|^Overlaps/ })).toHaveAttribute(
        'aria-disabled',
        'true',
      );
    }
    await wait(300);
    expect(within(panel).getByRole('alert')).toHaveTextContent(text);
  });

  it('New block: back to times whose check failed before, no failure while they are checked again (round 5)', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    await user.click(await within(panel).findByRole('button', { name: 'Badminton Court 1' }));
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '19:00' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '20:00' } });
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Coaching',
    );
    let failLate = true;
    server.use(
      http.post(api('/admin/blocks/preview'), async ({ request }) => {
        const body = (await request.clone().json()) as { end_time?: string };
        if (!String(body.end_time).includes('20:30')) return undefined;
        if (failLate) {
          return HttpResponse.json(
            { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
            { status: 500 },
          );
        }
        await delay(400);
        return undefined;
      }),
    );
    const ends = within(panel).getByLabelText('Ends');
    fireEvent.change(ends, { target: { value: '20:30' } });
    await within(panel).findByRole('alert', undefined, { timeout: 3000 });
    fireEvent.change(ends, { target: { value: '20:00' } });
    await waitFor(() => expect(within(panel).queryByRole('alert')).toBeNull(), { timeout: 3000 });
    failLate = false;
    fireEvent.change(ends, { target: { value: '20:30' } });
    for (let n = 0; n < 8; n += 1) {
      await wait(100);
      expect(within(panel).queryByRole('alert')).toBeNull();
    }
  });

  it('Edit block: the same', async () => {
    const user = userEvent.setup();
    const queryClient = createTestQueryClient();
    renderPage(queryClient);
    await user.click(
      await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
    );
    const panel = await screen.findByRole('region', { name: 'Edit block' });
    fireEvent.change(within(panel).getByLabelText('Reason students will see'), {
      target: { value: 'Inter-college final' },
    });
    const save = within(panel).getByRole('button', { name: /^Save/ });
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    server.use(
      http.patch(api('/admin/blocks/:id'), async () => {
        await delay(200);
        return HttpResponse.json(
          { error_code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: 'r' },
          { status: 500 },
        );
      }),
    );
    const ends = within(panel).getByLabelText<HTMLInputElement>('Ends');
    const [h, m] = ends.value.split(':').map(Number);
    const later = `${String(h + (m === 30 ? 1 : 0)).padStart(2, '0')}:${m === 30 ? '00' : '30'}`;
    fireEvent.change(ends, { target: { value: later } });
    const alert = await within(panel).findByRole('alert', undefined, { timeout: 3000 });
    const text = alert.textContent ?? '';
    void queryClient.refetchQueries({ type: 'active' });
    for (const ms of [40, 80]) {
      await wait(ms);
      expect(within(panel).getByRole('alert')).toHaveTextContent(text);
    }
  });
});
