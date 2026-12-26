import { delay, http } from 'msw';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId, PERSONAS } from '@/mocks/personas';
import { findUser, toAdminStudent, toMe } from '@/mocks/rules';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import { IdPhoto } from './IdPhoto';
import VerificationsPage from './VerificationsPage';
import { shortcutUndo } from './verificationModel';

/*
 * A student re-sends their ID photos while staff have the card open. The photo's path does not
 * change, so the screen kept the old image: staff could approve or reject photos never shown.
 * Every photo carries `id_card_uploaded_at` in its URL and key, and a decision carries the time
 * of the photos first shown, so new ones are refused once before they can be decided on.
 * Nothing is decided before the photos have loaded, a refusal never counts as having looked, and
 * the open student stays open until staff move on (independent review of #378, 26 Dec 2026).
 */
const photos = autoLoadIdPhotos();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  vi.unstubAllGlobals();
  shortcutUndo.ms = 5000;
});
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

const CHANGED = 'This student has sent new photos since you opened them. Please look again.';

/** `id_card_uploaded_at` as the API sends it. */
const versionOf = (id: string) => toAdminStudent(findUser(id)!).id_card_uploaded_at!;

/** The student sends new photos; a minute later than before, so the queue order is kept. */
function resend(id: string) {
  const user = findUser(id)!;
  user.id_card_uploaded_at = new Date(Date.parse(user.id_card_uploaded_at!) + 60_000).toISOString();
}

const versionIn = (img: Element | null) =>
  new URL(img!.getAttribute('src')!, 'http://localhost').searchParams.get('v');

const photo = (side: 'Front' | 'Back', name = 'Riya Shah') =>
  screen.getByAltText(`${side} of ${name}'s ID card`);

/** Bodies of every decision sent (single PATCH and bulk POST). */
function track() {
  const sent: Array<Record<string, unknown>> = [];
  server.events.on('request:start', ({ request }) => {
    if (!/\/status$|\/bulk-approve$/.test(new URL(request.url).pathname)) return;
    const index = sent.push({}) - 1;
    void request
      .clone()
      .json()
      .then((body: Record<string, unknown>) => {
        sent[index] = body;
      });
  });
  return sent;
}

function renderIdChecks(width = 1440) {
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
  setPersonaId('admin');
  const me = toMe(findUser(PERSONAS.find((p) => p.id === 'admin')!.userId!)!);
  const queryClient = createTestQueryClient();
  const user = userEvent.setup();
  const view = renderRoutes([{ path: '/admin/verifications', element: <VerificationsPage /> }], {
    initialPath: '/admin/verifications',
    session: makeSession(me),
    queryClient,
  });
  /** What the 30 s poll does. */
  const poll = () => act(() => queryClient.invalidateQueries());
  return { user, poll, ...view };
}

async function openRiya(width?: number) {
  const app = renderIdChecks(width);
  const heading = await screen.findByRole('heading', { level: 2, name: 'Riya Shah' });
  act(() => heading.focus());
  return app;
}

const panelKey = (key: string) =>
  fireEvent.keyDown(screen.getByRole('heading', { level: 2 }), { key });

describe('ID photos re-sent while a staff member looks at them', () => {
  it('the review panel swaps both photos for new images once the list has the new time', async () => {
    const { poll } = await openRiya();
    const first = versionOf('u-riya');
    const front = photo('Front');
    const back = photo('Back');
    expect(versionIn(front)).toBe(first);
    expect(versionIn(back)).toBe(first);
    fireEvent.load(front);

    resend('u-riya');
    expect(versionOf('u-riya')).not.toBe(first);
    await poll();

    await waitFor(() => expect(versionIn(photo('Front'))).toBe(versionOf('u-riya')));
    expect(versionIn(photo('Back'))).toBe(versionOf('u-riya'));
    // A new element, so the old picture is never left on screen while the new one loads.
    expect(photo('Front')).not.toBe(front);
    expect(photo('Back')).not.toBe(back);
    expect(front).not.toBeInTheDocument();
  });

  it('on a phone too, both photos and the zoom view swap', async () => {
    const { user, poll } = await openRiya(390);
    const front = photo('Front');
    await user.click(screen.getByRole('button', { name: /Zoom: Back of Riya Shah/ }));
    const sheet = screen.getByRole('dialog', { name: "Riya Shah's ID card" });

    resend('u-riya');
    await poll();

    await waitFor(() =>
      expect(versionIn(within(sheet).getByRole('img'))).toBe(versionOf('u-riya')),
    );
    await user.keyboard('{Escape}');
    expect(versionIn(photo('Front'))).toBe(versionOf('u-riya'));
    expect(versionIn(photo('Back'))).toBe(versionOf('u-riya'));
    expect(front).not.toBeInTheDocument();
  });

  it('an open zoom view swaps too', async () => {
    const { user, poll } = await openRiya();
    await user.click(screen.getByRole('button', { name: /Zoom: Front of Riya Shah/ }));
    const sheet = screen.getByRole('dialog', { name: "Riya Shah's ID card" });
    const before = within(sheet).getByRole('img');
    expect(versionIn(before)).toBe(versionOf('u-riya'));

    resend('u-riya');
    await poll();

    await waitFor(() =>
      expect(versionIn(within(sheet).getByRole('img'))).toBe(versionOf('u-riya')),
    );
    expect(within(sheet).getByRole('img')).not.toBe(before);
  });

  it('a photo that had failed to load is tried afresh when new photos arrive', async () => {
    const { poll } = await openRiya();
    fireEvent.error(photo('Front'));
    expect(screen.getByText("Photo couldn't load. Try again.")).toBeInTheDocument();

    resend('u-riya');
    await poll();

    await waitFor(() =>
      expect(screen.queryByText("Photo couldn't load. Try again.")).not.toBeInTheDocument(),
    );
    expect(versionIn(photo('Front'))).toBe(versionOf('u-riya'));
  });

  it("preloads the next student's photos under the very URL the panel will ask for", async () => {
    const preloaded: string[] = [];
    vi.stubGlobal(
      'Image',
      class {
        set src(url: string) {
          preloaded.push(url);
        }
      },
    );
    const { user, poll } = await openRiya();
    const meera = (version: string) =>
      preloaded.filter(
        (url) =>
          url.includes('/u-meera/') &&
          new URL(url, 'http://localhost').searchParams.get('v') === version,
      );
    await waitFor(() => expect(meera(versionOf('u-meera'))).toHaveLength(2));
    const asked = meera(versionOf('u-meera'));

    await user.click(screen.getByRole('button', { name: 'Next student' }));
    expect(
      [photo('Front', 'Meera Vora'), photo('Back', 'Meera Vora')].map((i) => i.getAttribute('src')),
    ).toEqual(asked);

    await user.click(screen.getByRole('button', { name: 'Previous student' }));
    resend('u-meera');
    await poll();
    await waitFor(() => expect(meera(versionOf('u-meera'))).toHaveLength(2));
  });

  it('photos of a student who is not waiting carry the time too', async () => {
    const { user } = await openRiya();
    await user.click(screen.getByRole('button', { name: /^Rejected/ }));
    const id = db.users.find(
      (u) => u.verification_status === 'REVOKED' && u.id_card_uploaded_at,
    )!.id;
    const name = findUser(id)!.full_name!;
    await waitFor(() => expect(versionIn(photo('Front', name))).toBe(versionOf(id)));
  });

  it('the zoom view of a student who is not waiting swaps too', async () => {
    const { user, poll } = await openRiya();
    await user.click(screen.getByRole('button', { name: /^Rejected/ }));
    const id = db.users.find(
      (u) => u.verification_status === 'REVOKED' && u.id_card_uploaded_at,
    )!.id;
    const name = findUser(id)!.full_name!;
    await user.click(
      await screen.findByRole('button', { name: `Zoom: Front of ${name}'s ID card` }),
    );
    const sheet = screen.getByRole('dialog', { name: `${name}'s ID card` });

    // Sent again and already rejected again, both between two refetches: still on this list.
    resend(id);
    await poll();

    await waitFor(() => expect(versionIn(within(sheet).getByRole('img'))).toBe(versionOf(id)));
  });

  it('"Select several": the thumbnail and an open preview swap', async () => {
    const { user, poll, container } = await openRiya();
    await user.click(screen.getByRole('button', { name: 'Select several' }));
    const thumb = () => container.querySelector('img[alt=""][src*="/u-riya/id-card/front"]');
    expect(versionIn(thumb())).toBe(versionOf('u-riya'));
    const before = thumb();
    await user.click(screen.getByRole('button', { name: /Riya Shah.*see photos/ }));
    const sheet = screen.getByRole('dialog', { name: "Riya Shah's ID card" });

    resend('u-riya');
    await poll();

    await waitFor(() => expect(versionIn(thumb())).toBe(versionOf('u-riya')));
    expect(thumb()).not.toBe(before);
    expect(versionIn(within(sheet).getByRole('img'))).toBe(versionOf('u-riya'));
  });

  it('a retry keeps the time in the URL', () => {
    const version = '2026-12-11T10:42:00.123456+05:30';
    render(
      <IdPhoto
        userId="u1"
        name="Riya"
        side="front"
        version={version}
        zoomHint="Zoom"
        onZoom={() => {}}
      />,
    );
    fireEvent.error(screen.getByRole('img'));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    const src = screen.getByRole('img').getAttribute('src')!;
    expect(versionIn(screen.getByRole('img'))).toBe(version);
    expect(new URL(src, 'http://localhost').searchParams.get('retry')).toBe('1');
  });
});

describe('a decision is about the photos that were on screen', () => {
  async function openSheet(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Reject…' }));
    return screen.getByRole('alertdialog', { name: 'Why are you rejecting it?' });
  }

  async function submit(user: ReturnType<typeof userEvent.setup>, sheet: HTMLElement) {
    await user.click(within(sheet).getByRole('button', { name: 'Photo is blurry or too dark' }));
    await user.click(within(sheet).getByRole('button', { name: 'Reject and tell Riya' }));
  }

  /** Refused: nothing stored, the sheet closed, and the new photos are what is on screen. */
  async function expectRefused() {
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    // The unticked "send new photos" never reached the student.
    expect(findUser('u-riya')!.allow_reupload).not.toBe(false);
    expect(screen.queryByText(/^Rejected\./)).not.toBeInTheDocument();
    await waitFor(() => expect(versionIn(photo('Front'))).toBe(versionOf('u-riya')));
  }

  const approveButton = () => screen.getByRole('button', { name: /^Approve( ID)?$/ });

  /** The refusal is on screen, and so are the new photos, with Riya still waiting. */
  async function expectToldToLookAgain() {
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    await waitFor(() => expect(versionIn(photo('Front'))).toBe(versionOf('u-riya')));
    await waitFor(() => expect(approveButton()).not.toHaveAttribute('aria-disabled'));
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  }

  it.each([
    ['desktop', 1440],
    ['phone', 390],
  ])(
    'Approve after a poll swapped the photos (%s): refused once, then approves the new ones',
    async (_, width) => {
      const sent = track();
      const { user, poll } = await openRiya(width);
      const seen = versionOf('u-riya');

      resend('u-riya');
      await poll();
      await waitFor(() => expect(versionIn(photo('Front'))).toBe(versionOf('u-riya')));
      await user.click(approveButton());

      await expectToldToLookAgain();
      expect(sent[0]).toMatchObject({ expected_id_card_uploaded_at: seen });

      await user.click(approveButton());

      await waitFor(() => expect(findUser('u-riya')!.verification_status).toBe('APPROVED'));
      expect(sent[1]).toMatchObject({ expected_id_card_uploaded_at: versionOf('u-riya') });
    },
  );

  it('a third set of photos after being told is refused again', async () => {
    const sent = track();
    const { user, poll } = await openRiya();
    resend('u-riya');
    await user.click(approveButton());
    await expectToldToLookAgain();
    const second = versionOf('u-riya');

    resend('u-riya');
    await poll();
    await waitFor(() => expect(versionIn(photo('Front'))).toBe(versionOf('u-riya')));
    await user.click(approveButton());

    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() => expect(sent[1]).toMatchObject({ expected_id_card_uploaded_at: second }));
    await waitFor(() => expect(approveButton()).not.toHaveAttribute('aria-disabled'));
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  it('photos deleted while the reject sheet is open: said, and on to the next student', async () => {
    const { user } = await openRiya();
    const sheet = await openSheet(user);
    findUser('u-riya')!.id_card_uploaded_at = null;

    await submit(user, sheet);

    expect(await screen.findByText(/^This student's photos were deleted/)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2 })).not.toHaveTextContent('Riya Shah'),
    );
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  it('the first student, shown without being picked, stays when new photos move them back', async () => {
    const { poll } = renderIdChecks();
    const first = await screen.findByRole('heading', { level: 2 });
    const name = first.textContent;
    const id = db.users.find((u) => u.full_name === name)!.id;

    // Sent now: the youngest in a queue that is oldest first.
    findUser(id)!.id_card_uploaded_at = new Date(Date.now() + 86_400_000).toISOString();
    await poll();

    await waitFor(() => expect(versionIn(photo('Front', name))).toBe(versionOf(id)));
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(name);
    expect(screen.queryByText(/^Student 1 of/)).not.toBeInTheDocument();
  });

  it('reject after a re-send the page has not heard of: 409, nothing changes', async () => {
    const sent = track();
    const { user } = await openRiya();
    const seen = versionOf('u-riya');
    const sheet = await openSheet(user);
    await user.click(within(sheet).getByRole('checkbox', { name: /Let Riya send new photos/ }));
    resend('u-riya');

    await submit(user, sheet);

    await expectRefused();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ allow_reupload: false, expected_id_card_uploaded_at: seen });
  });

  it('new photos arriving under the open sheet are not rejected unseen', async () => {
    const sent = track();
    const { user, poll } = await openRiya();
    const seen = versionOf('u-riya');
    const sheet = await openSheet(user);

    resend('u-riya');
    await poll();
    await waitFor(() => expect(versionIn(photo('Front'))).toBe(versionOf('u-riya')));
    await submit(user, sheet);

    await expectRefused();
    expect(sent[0]).toMatchObject({ expected_id_card_uploaded_at: seen });
  });

  it('the R key pins the photos too, and a second look can then reject the new ones', async () => {
    const sent = track();
    const { user, poll } = await openRiya();
    const seen = versionOf('u-riya');
    panelKey('r');
    resend('u-riya');
    await poll();
    await submit(user, screen.getByRole('alertdialog'));
    await expectRefused();
    expect(sent[0]).toMatchObject({ expected_id_card_uploaded_at: seen });

    await submit(user, await openSheet(user));

    expect(await screen.findByText('Rejected. Riya will get an email.')).toBeInTheDocument();
    expect(sent[1]).toMatchObject({ expected_id_card_uploaded_at: versionOf('u-riya') });
    expect(findUser('u-riya')!.verification_status).toBe('REVOKED');
  });

  it('an A still waiting when new photos arrive is refused, not approved', async () => {
    shortcutUndo.ms = 300;
    const sent = track();
    const { poll } = await openRiya();
    const seen = versionOf('u-riya');
    panelKey('a');

    resend('u-riya');
    await poll();

    await expectToldToLookAgain();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ expected_id_card_uploaded_at: seen });
  });

  it('an A still waiting survives a poll that changes nothing', async () => {
    shortcutUndo.ms = 60_000;
    const sent = track();
    const { poll, unmount } = await openRiya();
    panelKey('a');

    await poll();
    expect(screen.getByText('Approving Riya…')).toBeInTheDocument();
    unmount();

    await waitFor(() => expect(findUser('u-riya')!.verification_status).toBe('APPROVED'));
    expect(sent).toHaveLength(1);
  });

  it('an A sent as the panel closes carries the photos that were on screen', async () => {
    shortcutUndo.ms = 60_000;
    const sent = track();
    const { poll, unmount } = await openRiya();
    const seen = versionOf('u-riya');
    panelKey('a');
    resend('u-riya');
    await poll();

    unmount();

    await waitFor(() => expect(sent[0]).toMatchObject({ expected_id_card_uploaded_at: seen }));
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  async function tick(user: ReturnType<typeof userEvent.setup>, ...names: string[]) {
    await user.click(screen.getByRole('button', { name: 'Select several' }));
    for (const name of names) {
      await user.click(screen.getByRole('checkbox', { name: `Select ${name}` }));
    }
  }

  const approveTicked = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: /^Approve \d+ students?$/ }));

  const box = (name = 'Riya Shah') => screen.getByRole('checkbox', { name: `Select ${name}` });

  async function preview(user: ReturnType<typeof userEvent.setup>, ...sides: 'Back'[]) {
    await user.click(screen.getByRole('button', { name: /Riya Shah.*see photos/ }));
    const sheet = screen.getByRole('dialog', { name: "Riya Shah's ID card" });
    for (const side of sides) await user.click(within(sheet).getByRole('radio', { name: side }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  }

  it.each([['ticked one by one'], ['ticked with Select all']])(
    '"Select several", %s: a student who sent new photos is unticked, and a second press leaves them',
    async (how) => {
      const { user, poll } = await openRiya();
      const seen = versionOf('u-riya');
      if (how === 'ticked with Select all') {
        await user.click(screen.getByRole('button', { name: 'Select several' }));
        await user.click(screen.getByRole('button', { name: 'Select all' }));
      } else {
        await tick(user, 'Riya Shah', 'Meera Vora');
      }
      const sent = track();
      resend('u-riya');

      // The page has not heard of them: the server leaves Riya out.
      await approveTicked(user);

      expect(
        await screen.findByText(/^Riya Shah sent new photos after you looked/),
      ).toBeInTheDocument();
      const times = sent[0].students as Array<Record<string, string>>;
      expect(times.find((s) => s.user_id === 'u-riya')!.expected_id_card_uploaded_at).toBe(seen);
      expect(findUser('u-meera')!.verification_status).toBe('APPROVED');

      await poll();
      await waitFor(() => expect(box()).toBeDisabled());
      expect(box()).not.toBeChecked();
      await user.click(screen.getByRole('button', { name: /^Approve \d+ students?$/ }));
      expect(sent).toHaveLength(1);
      expect(findUser('u-riya')!.verification_status).toBe('PENDING');
    },
  );

  it('"Select several": new photos seen on a refetch untick at once, with the reason', async () => {
    const { user, poll } = await openRiya();
    await tick(user, 'Riya Shah', 'Meera Vora');
    const sent = track();
    resend('u-riya');
    await poll();

    expect(
      await screen.findByText(/^Riya Shah sent new photos, so they are no longer ticked/),
    ).toBeInTheDocument();
    expect(box()).not.toBeChecked();
    expect(box()).toBeDisabled();
    expect(
      screen.getByText(/New photos: tap the name and look at the front and back/),
    ).toBeVisible();

    await approveTicked(user);
    await waitFor(() => expect(findUser('u-meera')!.verification_status).toBe('APPROVED'));
    expect(sent[0].students).toHaveLength(1);
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  it('"Select several": only the new front AND back on screen allow the tick again', async () => {
    const { user, poll } = await openRiya();
    await tick(user, 'Riya Shah');
    resend('u-riya');
    await poll();

    await preview(user);
    expect(box()).toBeDisabled();
    await preview(user, 'Back');
    expect(box()).toBeEnabled();
    await user.click(box());
    await approveTicked(user);

    await waitFor(() => expect(findUser('u-riya')!.verification_status).toBe('APPROVED'));
  });

  it('"Select several": photos that changed between the preview and the tick need a new look', async () => {
    const { user, poll } = await openRiya();
    await user.click(screen.getByRole('button', { name: 'Select several' }));
    await preview(user, 'Back');
    resend('u-riya');
    await poll();

    await waitFor(() => expect(box()).toBeDisabled());
  });

  it('"Select several": a third set of photos needs a third look', async () => {
    const { user, poll } = await openRiya();
    await tick(user, 'Riya Shah');
    resend('u-riya');
    await poll();
    await preview(user, 'Back');
    await user.click(box());
    resend('u-riya');
    await poll();

    await waitFor(() => expect(box()).toBeDisabled());
    expect(box()).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Approve 0 students' })).toBeDisabled();
  });

  it('"Select several": no tick before the thumbnail has loaded', async () => {
    photos.hold();
    const { user, container } = renderIdChecks();
    await user.click(await screen.findByRole('button', { name: 'Select several' }));

    expect(box()).toBeDisabled();
    expect(screen.getAllByText('Loading photo…').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByRole('button', { name: 'Approve 0 students' })).toBeDisabled();

    fireEvent.load(container.querySelector('img[src*="/u-riya/id-card/front"]')!);
    expect(box()).toBeEnabled();
    expect(box('Meera Vora')).toBeDisabled();
  });
});

describe('nothing is decided before the photos have loaded', () => {
  const approve = () => screen.getByRole('button', { name: /^Approve( ID)?$/ });
  const reject = () => screen.getByRole('button', { name: 'Reject…' });
  const off = (button: HTMLElement) => expect(button).toHaveAttribute('aria-disabled', 'true');
  const on = (button: HTMLElement) => expect(button).not.toHaveAttribute('aria-disabled');
  const WAIT = 'Wait for both photos to load.';
  const FAILED = "A photo couldn't load. Try again before approving. You can still reject.";

  async function openHeld(width?: number) {
    photos.hold();
    const app = await openRiya(width);
    return { ...app, sent: track() };
  }

  it('the keys hint keeps its place under the loading line, so the buttons do not move', async () => {
    await openHeld();
    const hint = () => screen.getByText(/A approve \(5 seconds to undo\)/);
    expect(hint()).toHaveClass('invisible');
    fireEvent.load(photo('Front'));
    fireEvent.load(photo('Back'));
    await waitFor(() => expect(hint()).not.toHaveClass('invisible'));
  });

  it.each([
    ['desktop', 1440],
    ['phone', 390],
  ])('loading (%s): Approve and Reject wait, and say why', async (_, width) => {
    const { user, sent } = await openHeld(width);
    off(approve());
    off(reject());
    expect(screen.getByText(WAIT)).toBeVisible();
    await user.click(approve());
    await user.click(reject());
    fireEvent.load(photo('Front'));
    off(approve());
    off(reject());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(sent).toHaveLength(0);

    fireEvent.load(photo('Back'));

    on(approve());
    on(reject());
    expect(screen.queryByText(WAIT)).not.toBeInTheDocument();
    await user.click(approve());
    await waitFor(() => expect(findUser('u-riya')!.verification_status).toBe('APPROVED'));
  });

  it('the A and R keys wait too', async () => {
    shortcutUndo.ms = 0;
    const { sent } = await openHeld();
    panelKey('a');
    panelKey('r');

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent).toHaveLength(0);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(findUser('u-riya')!.verification_status).toBe('PENDING');
  });

  it('a photo that failed: no approval, but rejecting stays possible; a retry waits again', async () => {
    const { user } = await openHeld();
    fireEvent.load(photo('Front'));
    fireEvent.error(photo('Back'));

    off(approve());
    on(reject());
    expect(screen.getByText(FAILED)).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    off(reject());
    fireEvent.error(photo('Back'));
    await user.click(reject());
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('new photos swapped in: blocked again until those have loaded', async () => {
    const { poll } = await openHeld();
    fireEvent.load(photo('Front'));
    fireEvent.load(photo('Back'));
    on(approve());

    resend('u-riya');
    await poll();
    await waitFor(() => expect(versionIn(photo('Front'))).toBe(versionOf('u-riya')));

    off(approve());
    off(reject());
  });

  it('stopping access waits for the photos on file as well', async () => {
    photos.hold();
    const { user } = renderIdChecks();
    await user.click(await screen.findByRole('button', { name: /^Approved/ }));
    const revoke = () => screen.getByRole('button', { name: 'Revoke access…' });
    await screen.findByRole('button', { name: 'Revoke access…' });
    const images = screen.queryAllByRole('img', { name: /'s ID card$/ });
    expect(images).toHaveLength(2);

    off(revoke());
    await user.click(revoke());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    fireEvent.load(images[0]);
    fireEvent.error(images[1]);
    on(revoke());
  });
});

describe('the open student stays open', () => {
  /** 20 more waiting students, all sent after the seeded 7: 27 in all, so Riya can leave page 1. */
  function seedLongQueue() {
    const aarav = findUser('u-aarav')!;
    const first = Date.parse(aarav.id_card_uploaded_at!);
    for (let i = 1; i <= 20; i += 1) {
      db.users.push({
        ...aarav,
        id: `u-extra-${i}`,
        full_name: `Extra Student ${String(i).padStart(2, '0')}`,
        email: `extra.${i}@ahduni.edu.in`,
        id_card_uploaded_at: new Date(first + i * 60_000).toISOString(),
      });
    }
  }

  /** Sends new photos now: the youngest in a queue that is oldest first, so onto page 2. */
  function resendToTheEnd(id: string) {
    // A whole minute: the mock's API form of the time drops the seconds.
    const later = Math.ceil(Date.now() / 60_000) * 60_000 + 86_400_000;
    findUser(id)!.id_card_uploaded_at = new Date(later).toISOString();
  }

  const heading = () => screen.getByRole('heading', { level: 2 });
  const approve = () => screen.getByRole('button', { name: 'Approve ID' });
  const ready = () => waitFor(() => expect(approve()).not.toHaveAttribute('aria-disabled'));
  const statuses = () =>
    db.users.filter((u) => u.verification_status === 'PENDING').map((u) => u.id);

  async function openLong() {
    seedLongQueue();
    const app = await openRiya();
    await ready();
    return app;
  }

  async function expectRiyaStillOpen() {
    await waitFor(() => expect(versionIn(photo('Front'))).toBe(versionOf('u-riya')));
    expect(heading()).toHaveTextContent('Riya Shah');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(heading()).toHaveTextContent('Riya Shah');
  }

  it('a poll moves them off page 1: same student, new photos; a second press approves them', async () => {
    const { user, poll } = await openLong();
    const before = statuses();
    resendToTheEnd('u-riya');
    await poll();
    await expectRiyaStillOpen();
    expect(screen.getByText('Now on another page')).toBeInTheDocument();

    await ready();
    await user.click(approve());
    expect(await screen.findByText(CHANGED)).toBeInTheDocument();
    await expectRiyaStillOpen();
    expect(statuses()).toEqual(before);

    await ready();
    await user.click(approve());
    await waitFor(() => expect(findUser('u-riya')!.verification_status).toBe('APPROVED'));
    expect(statuses()).toEqual(before.filter((id) => id !== 'u-riya'));
    await waitFor(() => expect(heading()).toHaveTextContent('Meera Vora'));
  });

  it.each([['Approve ID'], ['the A key']])(
    '%s on photos the page has not heard of: refused above the same student',
    async (how) => {
      shortcutUndo.ms = 0;
      const { user } = await openLong();
      const before = statuses();
      resendToTheEnd('u-riya');

      if (how === 'the A key') panelKey('a');
      else await user.click(approve());

      expect(await screen.findByText(CHANGED)).toBeInTheDocument();
      await expectRiyaStillOpen();
      expect(statuses()).toEqual(before);
    },
  );

  it('the approver’s own decision is never called someone else’s while it settles', async () => {
    const { user } = await openRiya();
    await ready();
    // The refetch after the decision is slow, so the waiting list drops Riya well before the
    // approval is reported back.
    server.use(
      http.get('*/admin/users', async ({ request }) => {
        if (request.url.includes('status=APPROVED')) await delay(400);
        return undefined;
      }),
    );
    const said: string[] = [];
    const watch = new MutationObserver(() => {
      if (document.body.textContent.includes('Someone else already checked this student.')) {
        said.push('said');
      }
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });

    await user.click(approve());
    expect(await screen.findByText('Approved. Riya will get an email.')).toBeInTheDocument();
    await waitFor(() => expect(heading()).toHaveTextContent('Meera Vora'));
    watch.disconnect();
    expect(said).toHaveLength(0);
  });

  it('decided by another staff member while off the page: said, no buttons, no swap', async () => {
    const { user, poll } = await openLong();
    resendToTheEnd('u-riya');
    await poll();
    await expectRiyaStillOpen();
    Object.assign(findUser('u-riya')!, { verification_status: 'APPROVED' });
    await poll();

    expect(
      await screen.findByText('Someone else already checked this student.'),
    ).toBeInTheDocument();
    expect(heading()).toHaveTextContent('Riya Shah');
    expect(screen.getByRole('alert')).toHaveTextContent('Someone else already checked');
    // Decided is not "on another page".
    expect(screen.getByText('No longer waiting')).toBeInTheDocument();
    expect(screen.queryByText('Now on another page')).not.toBeInTheDocument();
    // Focus was on the panel: it stays there, not on <body> once the buttons go.
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.queryByRole('button', { name: 'Approve ID' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject…' })).not.toBeInTheDocument();
    panelKey('a');
    panelKey('r');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next student waiting' }));
    await waitFor(() => expect(heading()).toHaveTextContent('Meera Vora'));
  });

  it.each([
    [
      'their photos were deleted',
      /^This student's photos were deleted/,
      () => {
        // As "Delete ID photos" leaves them: still PENDING, but off the waiting queue.
        Object.assign(findUser('u-riya')!, {
          id_card_uploaded_at: null,
          onboarding_complete: false,
        });
      },
    ],
    [
      'their account is gone',
      /^This student is no longer on ID checks/,
      () => {
        db.users.splice(
          db.users.findIndex((u) => u.id === 'u-riya'),
          1,
        );
      },
    ],
  ])('%s while open: said, and nothing to press', async (_, message, change) => {
    const { poll } = await openRiya();
    change();
    await poll();

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(heading()).toHaveTextContent('Riya Shah');
    expect(screen.queryByRole('button', { name: 'Approve ID' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reject…' })).not.toBeInTheDocument();
  });

  it('an A still waiting for a student someone else decided is dropped', async () => {
    shortcutUndo.ms = 60_000;
    const sent = track();
    const { poll, unmount } = await openRiya();
    await ready();
    panelKey('a');
    Object.assign(findUser('u-riya')!, { verification_status: 'REVOKED' });
    await poll();

    await screen.findByText('Someone else already checked this student.');
    expect(screen.queryByText('Approving Riya…')).not.toBeInTheDocument();
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent).toHaveLength(0);
  });
});
