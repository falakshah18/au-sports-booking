import { screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { findUser } from '@/mocks/rules';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';

autoLoadIdPhotos();

/*
 * ID checks, review of #354 round 3: controls that go away when used ("Select several", "Stop
 * selecting", "Approve N students", a phone list row, "All students", the pager, "Change" for the
 * end date) dropped keyboard focus to <body>.
 */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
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

async function open(width: number) {
  viewport(width);
  const app = renderApp('/admin/verifications', { persona: 'admin' });
  await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
  return app;
}

describe('"Select several" and the panel it opens', () => {
  it.each([1440, 390])('at %i px, "Select several" puts focus on the panel title', async (w) => {
    const { user } = await open(w);
    await user.click(screen.getAllByRole('button', { name: 'Select several' })[0]);
    expect(await screen.findByRole('heading', { name: 'Select students' })).toHaveFocus();
  });

  it.each([1440, 390])(
    'at %i px, "Stop selecting" puts focus back on "Select several"',
    async (w) => {
      const { user } = await open(w);
      await user.click(screen.getAllByRole('button', { name: 'Select several' })[0]);
      await user.click(await screen.findByRole('button', { name: 'Stop selecting' }));
      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: 'Select several' })[0]).toHaveFocus(),
      );
    },
  );

  it('"Approve 2 students" that closes the panel: focus on "Select several", or the page heading', async () => {
    const { user } = await open(1440);
    await user.click(screen.getByRole('button', { name: 'Select several' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Riya Shah' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Meera Vora' }));
    await user.click(screen.getByRole('button', { name: 'Approve 2 students' }));
    expect(await screen.findByText('Approved 2 students')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Select students' })).toBeNull(),
    );
    const bulk = screen.queryByRole('button', { name: 'Select several' });
    await waitFor(() =>
      expect(bulk ?? screen.getByRole('heading', { level: 1, name: 'ID checks' })).toHaveFocus(),
    );
  });
});

describe('phones: the list and a student are two views', () => {
  it('a row in the list puts focus on the student it opens', async () => {
    const { user } = await open(390);
    await user.click(screen.getByRole('button', { name: 'All students' }));
    const list = await screen.findByRole('region', { name: 'Students' });
    await user.click(within(list).getByRole('button', { name: /Meera Vora/ }));
    const heading = await screen.findByRole('heading', { level: 2, name: 'Meera Vora' });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('a row of another filter (no review panel) puts focus on that student', async () => {
    const { user } = await open(390);
    await user.click(screen.getByRole('button', { name: 'All students' }));
    const list = await screen.findByRole('region', { name: 'Students' });
    await user.click(within(list).getByRole('button', { name: /^Approved/ }));
    const row = (await within(list).findAllByRole('button', { name: /@/ }))[0];
    await user.click(row);
    await waitFor(() =>
      expect(document.getElementById('manage-student-name')).toBe(document.activeElement),
    );
  });

  it('"All students" puts focus on the student it came from, in the list', async () => {
    const { user } = await open(390);
    await user.click(screen.getByRole('button', { name: 'All students' }));
    const list = await screen.findByRole('region', { name: 'Students' });
    await waitFor(() =>
      expect(within(list).getByRole('button', { name: /Riya Shah/ })).toHaveFocus(),
    );
  });
});

describe('the pager', () => {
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

  it('"Next" puts focus on the first student of the new page, not <body>', async () => {
    seedLongQueue();
    const { user } = await open(1440);
    const pager = screen.getByRole('navigation', { name: 'Pages of students' });
    await user.click(within(pager).getByRole('button', { name: 'Next' }));
    const list = screen.getByRole('region', { name: 'Students' });
    await waitFor(() => expect(within(list).getByText(/26–27 of 27/)).toBeInTheDocument());
    await waitFor(() =>
      expect(within(list).getAllByRole('listitem')[0].firstElementChild).toHaveFocus(),
    );
  });

  it('"Next" on a page already loaded keeps focus on the pager, even at the last page', async () => {
    seedLongQueue();
    const { user } = await open(1440);
    const pager = () => screen.getByRole('navigation', { name: 'Pages of students' });
    await user.click(within(pager()).getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(within(pager()).getByText(/26–27 of 27/)).toBeInTheDocument());
    await user.click(within(pager()).getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(within(pager()).getByText(/1–25 of 27/)).toBeInTheDocument());
    const next = within(pager()).getByRole('button', { name: 'Next' });
    await user.click(next);
    await waitFor(() => expect(within(pager()).getByText(/26–27 of 27/)).toBeInTheDocument());
    const nextAgain = within(pager()).getByRole('button', { name: 'Next' });
    expect(nextAgain).toHaveAttribute('aria-disabled', 'true');
    expect(nextAgain).toHaveFocus();
    await user.click(nextAgain);
    expect(within(pager()).getByText(/26–27 of 27/)).toBeInTheDocument();
  });
});

describe('"Change" for the end date', () => {
  it('puts focus in the date field it opens', async () => {
    const { user } = await open(1440);
    await user.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getByLabelText(/Access lasts until/)).toHaveFocus();
  });
});
