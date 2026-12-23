import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId } from '@/mocks/personas';
import { api, ensureMockCsrfCookie } from '@/mocks/utils';
import { makeMe, makeSession, renderWithProviders } from '@/test/utils';
import BlocksPage from './BlocksPage';

/* Super admin raters, 22 Dec 2026: Block courts. */
vi.setConfig({ testTimeout: 30_000 });
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
  setPersonaId('super_admin');
});

function renderPage() {
  const me = makeMe({ id: 'u-sonia', role: 'super_admin', full_name: 'Sonia Mehta' });
  return renderWithProviders(<BlocksPage />, { session: makeSession(me) });
}

function requests(method: string, path: RegExp) {
  const seen: Array<{ url: string; body: unknown }> = [];
  server.events.on('request:start', ({ request }) => {
    const pathname = new URL(request.url).pathname;
    if (request.method !== method || !path.test(pathname)) return;
    const entry = { url: request.url, body: undefined as unknown };
    seen.push(entry);
    void request
      .clone()
      .text()
      .then((text) => {
        entry.body = text ? JSON.parse(text) : undefined;
      });
  });
  return seen;
}

/** A window whose width can change mid-test (a phone turned sideways, a tablet rotated). */
function resizableWindow(initialDesktop: boolean) {
  let desktop = initialDesktop;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('min-width: 1024px') ? desktop : false;
    },
    media: query,
    onchange: null,
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
  return (next: boolean) =>
    act(() => {
      desktop = next;
      listeners.forEach((l) => l());
    });
}

async function openEdit(user: ReturnType<typeof userEvent.setup>) {
  // "Inter-college practice" on Badminton Court 2, 4–6 PM in two days (a Practice day 6–7 PM).
  await user.click(
    await screen.findByRole('button', { name: /^Edit block: .*Inter-college practice$/ }),
  );
  return screen.findByRole('region', { name: 'Edit block' });
}

describe('Edit block — raters, 22 Dec 2026', () => {
  it('while the new times overlap another block, Save is off and sends nothing', async () => {
    const user = userEvent.setup();
    const saves = requests('PATCH', /\/admin\/blocks\//);
    renderPage();
    const panel = await openEdit(user);
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '18:30' } });
    const button = await within(panel).findByRole(
      'button',
      { name: 'Overlaps the “Practice” block' },
      { timeout: 3000 },
    );
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.click(button);
    await new Promise((r) => setTimeout(r, 50));
    expect(saves.filter((s) => (s.body as { confirm?: boolean })?.confirm === true)).toEqual([]);
    expect(within(panel).queryByText("The block wasn't changed")).not.toBeInTheDocument();
  });

  it('a refused save stops showing its message once the times are changed again', async () => {
    const user = userEvent.setup();
    let refuse = true;
    server.use(
      http.patch(api('/admin/blocks/:id'), async ({ request }) => {
        const body = (await request.clone().json()) as { confirm?: boolean };
        if (body.confirm && refuse) {
          refuse = false;
          return HttpResponse.json(
            {
              error_code: 'SLOT_UNAVAILABLE',
              message: 'Badminton Court 2 is already blocked then.',
              request_id: 'r1',
            },
            { status: 409 },
          );
        }
        return undefined;
      }),
    );
    renderPage();
    const panel = await openEdit(user);
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:30' } });
    const save = await within(panel).findByRole(
      'button',
      { name: 'Save changes' },
      { timeout: 3000 },
    );
    // Wait for the clash check on these exact times (Save stays off until it answers).
    await waitFor(() => expect(save).not.toHaveAttribute('aria-disabled'), { timeout: 3000 });
    await user.click(save);
    expect(await within(panel).findByText("The block wasn't changed")).toBeInTheDocument();
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:15' } });
    expect(within(panel).queryByText("The block wasn't changed")).not.toBeInTheDocument();
  });

  it('keeps Save in view: the form buttons stick to the bottom of the window (SAD-07)', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await openEdit(user);
    const actions = within(panel).getByRole('button', { name: 'Cancel' }).parentElement!;
    expect(actions).toHaveClass('lg:sticky', 'lg:bottom-0');
    // Not a scroll box of its own: at 1280 x 800 a 680 px sticky panel started 210 px down, so
    // its bottom (and the stuck buttons) sat 88 px below the window (live check, 23 Dec 2026).
    expect(panel.className).not.toMatch(/overflow-y-auto|max-h-/);
  });
});

describe('Remove block — raters, 22 Dec 2026', () => {
  it('a triple tap on Remove sends one delete', async () => {
    const user = userEvent.setup();
    const deletes = requests('DELETE', /\/admin\/blocks/);
    renderPage();
    await user.click(
      await screen.findByRole('button', { name: /^Remove block: .*Inter-college practice$/ }),
    );
    const sheet = await screen.findByRole('alertdialog', { name: 'Remove this block?' });
    await user.tripleClick(within(sheet).getByRole('button', { name: /^Remove/ }));
    await screen.findByText('Block removed. Students can book these times again.');
    expect(deletes).toHaveLength(1);
  });
});

describe('New block — raters, 22 Dec 2026', () => {
  it('turning the screen (panel ↔ wizard) keeps what was typed', async () => {
    const setDesktop = resizableWindow(true);
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Team training',
    );

    // Narrower than 1024: the panel becomes the phone wizard.
    setDesktop(false);
    const wizard = await screen.findByRole('dialog', { name: 'New block' });
    expect(
      within(wizard).getByRole('button', { name: 'Lawn tennis Court 1', pressed: true }),
    ).toBeInTheDocument();

    // And back: still there.
    setDesktop(true);
    const again = await screen.findByRole('region', { name: 'New block' });
    await waitFor(() =>
      expect(
        within(again).getByRole<HTMLInputElement>('textbox', { name: 'Reason students will see' })
          .value,
      ).toBe('Team training'),
    );
  });

  it('the New block buttons stick to the bottom of the panel (SAD-07)', async () => {
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    const actions = within(panel).getByRole('button', { name: 'Cancel' }).parentElement!;
    expect(actions).toHaveClass('lg:sticky', 'lg:bottom-0');
  });

  it('a block saved, the next New block starts empty', async () => {
    const user = userEvent.setup();
    renderPage();
    const panel = await screen.findByRole('region', { name: 'New block' });
    fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '16:00' } });
    fireEvent.change(within(panel).getByLabelText('Ends'), { target: { value: '17:00' } });
    await user.click(await within(panel).findByRole('button', { name: 'Lawn tennis Court 1' }));
    await user.type(
      within(panel).getByRole('textbox', { name: 'Reason students will see' }),
      'Team training',
    );
    await user.click(
      await within(panel).findByRole('button', { name: 'Block court' }, { timeout: 3000 }),
    );
    await screen.findByText(/Court blocked/);
    await user.click(screen.getByRole('button', { name: 'New block' }));
    const fresh = await screen.findByRole('region', { name: 'New block' });
    expect(
      within(fresh).getByRole<HTMLInputElement>('textbox', { name: 'Reason students will see' })
        .value,
    ).toBe('');
    expect(db.blocks.some((b) => b.reason === 'Team training')).toBe(true);
  });
});
