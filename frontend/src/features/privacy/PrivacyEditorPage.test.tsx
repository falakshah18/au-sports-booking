import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toIstDateString } from '@/lib/time';
import { mockNow } from '@/mocks/clock';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api, apiError } from '@/mocks/utils';
import { renderApp } from '@/test/app';
import { DEFAULT_NOTICE } from './defaultNotice';

/*
 * Privacy notice editor (/admin/privacy, Super admin only, 21 Dec 2026) against the mock API:
 * built-in text first, live preview, Publish rules, the confirm dialog, the toasts, and the 409
 * when someone else published meanwhile.
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

const WAIT = { timeout: 5_000 };

async function openEditor() {
  const view = renderApp('/admin/privacy', { persona: 'super_admin' });
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The notice/ }, WAIT);
  return { ...view, box };
}

const publishButton = () =>
  within(screen.getByRole('main')).getAllByRole('button', { name: 'Publish new version' })[0];
const discardButton = () => screen.getByRole('button', { name: 'Discard changes' });
const preview = () => screen.getByRole('region', { name: 'What everyone sees' });

/** Replace the whole text at once (typing 7,000 characters is slow and adds nothing). */
const setText = (box: HTMLTextAreaElement, text: string) =>
  fireEvent.change(box, { target: { value: text } });

/** Someone else publishes from another device: the open page doesn't know yet. */
function publishedElsewhere(body: string, version = `${toIstDateString(mockNow())}`) {
  db.privacyVersions.push({
    version,
    body,
    published_at: mockNow().toISOString(),
    published_by_name: 'Ravi Kumar',
  });
}

async function confirmPublish(user: ReturnType<typeof renderApp>['user']) {
  await user.click(publishButton());
  const dialog = await screen.findByRole('alertdialog', {
    name: 'Publish the new privacy notice?',
  });
  await user.click(within(dialog).getByRole('button', { name: 'Publish new version' }));
}

describe('PrivacyEditorPage', () => {
  it('loads the built-in notice when nothing is published, with its preview', async () => {
    const { box } = await openEditor();
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy notice' })).toBeVisible();
    expect(box.value).toBe(DEFAULT_NOTICE);
    expect(
      screen.getByText(
        'The built-in notice is showing. Publishing saves your text as the first version.',
      ),
    ).toBeVisible();
    expect(within(preview()).getByRole('heading', { level: 2, name: 'Who we are' })).toBeVisible();
    // Untouched, the built-in notice cannot be published: everyone already agreed to it, and a new
    // version would ask them again (reviewer, 24 Dec 2026). An edit makes it the first version.
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Edit the notice to publish it as the first version.')).toBeVisible();
    expect(discardButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('updates the preview as the text changes', async () => {
    const { box, user } = await openEditor();
    await user.clear(box);
    await user.type(box, '## Fresh heading{enter}A new line.{enter}- A bullet');
    const shown = within(preview());
    expect(shown.getByRole('heading', { level: 2, name: 'Fresh heading' })).toBeVisible();
    expect(shown.getByText('A new line.')).toBeVisible();
    expect(shown.getByRole('listitem')).toHaveTextContent('A bullet');
    expect(shown.queryByRole('heading', { name: 'Who we are' })).not.toBeInTheDocument();
  });

  it('disables Publish for empty text and says why', async () => {
    const { box } = await openEditor();
    setText(box, ' \n \n');
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Write the privacy notice before you publish it.')).toBeVisible();
    expect(within(preview()).getByText('Nothing to show yet.')).toBeVisible();
  });

  it('disables Publish over 20,000 characters, and allows exactly 20,000', async () => {
    const { box } = await openEditor();
    setText(box, 'x'.repeat(20_001));
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(
      screen.getByText('Keep the privacy notice to 20,000 characters or fewer.'),
    ).toBeVisible();
    setText(box, 'x'.repeat(20_000));
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
  });

  it('disables Publish when the text is the published one, even with extra spaces or Windows line endings', async () => {
    publishedElsewhere('## Published\nThe current text.');
    const { box } = await openEditor();
    expect(box.value).toBe('## Published\nThe current text.');
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    setText(box, '  ## Published  \r\nThe current text.   \n\n');
    // Only spacing changed: the API would store the same text.
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    // A new blank line is a new paragraph break, so it is a change.
    setText(box, '## Published\n\nThe current text.');
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
    setText(box, '## Published\nThe current text, changed.');
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
  });

  it('asks before publishing; "Keep editing" closes it and publishes nothing', async () => {
    const { box, user } = await openEditor();
    setText(box, '## Mine\nMy text.');
    await user.click(publishButton());
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Publish the new privacy notice?',
    });
    // 22 Dec 2026: a new notice asks everyone to agree again, so the dialog says so first.
    expect(dialog).toHaveTextContent(
      'It replaces the notice everyone sees at once, and asks every student and booking staff member to agree to it again before their next booking. Every version is kept in the Activity log, and you can publish another version later.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(db.privacyVersions).toHaveLength(0);
    expect(box.value).toBe('## Mine\nMy text.');
  });

  it('publishes the cleaned text, shows a success toast and the new version line', async () => {
    const { box, user } = await openEditor();
    setText(box, '  ## Mine  \r\n\r\n\r\nMy text.  ');
    await confirmPublish(user);
    const day = toIstDateString(mockNow());
    expect(
      await screen.findByText(`Published version ${day}. It shows on the privacy notice now.`),
    ).toBeVisible();
    expect(db.privacyVersions.at(-1)!.body).toBe('## Mine\n\nMy text.');
    expect(
      await screen.findByText(/^Version \d{4}-\d{2}-\d{2}, published .* by Sonia Mehta\.$/),
    ).toBeVisible();
    // The editor now holds the published text, unchanged, so Publish is off again.
    expect(box.value).toBe('## Mine\n\nMy text.');
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(discardButton()).toHaveAttribute('aria-disabled', 'true');
    expect(db.audit.filter((row) => row.action_type === 'PRIVACY_PUBLISHED')).toHaveLength(1);
  });

  it('says nothing was published when the API already has the same text (200)', async () => {
    const { box, user } = await openEditor();
    setText(box, '## Same\nSame text.');
    // Someone else published exactly this text meanwhile.
    publishedElsewhere('## Same\nSame text.');
    await confirmPublish(user);
    expect(
      await screen.findByText('The notice is unchanged, so nothing was published.'),
    ).toBeVisible();
    expect(db.privacyVersions).toHaveLength(1);
    expect(screen.queryByText('Not published')).not.toBeInTheDocument();
  });

  it('409: shows the stale banner and keeps the draft; Reload rebases it so it can be published', async () => {
    const { box, user } = await openEditor();
    setText(box, '## Mine\nMy draft.');
    publishedElsewhere('## Theirs\nTheir text.');
    await confirmPublish(user);

    expect(await screen.findByText('Not published')).toBeVisible();
    expect(
      screen.getByText(
        'Someone else published a new privacy notice since you opened this page. Reload to see it; your changes stay in the editor.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(box.value).toBe('## Mine\nMy draft.');
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');

    await user.click(screen.getByRole('button', { name: 'Reload the notice' }));
    await waitFor(() => expect(screen.queryByText('Not published')).not.toBeInTheDocument());
    // The draft is kept and now based on their version.
    expect(box.value).toBe('## Mine\nMy draft.');
    expect(screen.getByText(/^Version .* by Ravi Kumar\.$/)).toBeVisible();
    expect(publishButton()).not.toHaveAttribute('aria-disabled');

    await confirmPublish(user);
    expect(await screen.findByText(/^Published version .*\.2\. It shows/)).toBeVisible();
    expect(db.privacyVersions.map((row) => row.body)).toEqual([
      '## Theirs\nTheir text.',
      '## Mine\nMy draft.',
    ]);
  });

  it('Discard changes goes back to the current text', async () => {
    const { box, user } = await openEditor();
    setText(box, 'Something else.');
    expect(discardButton()).not.toHaveAttribute('aria-disabled');
    await user.click(discardButton());
    expect(box.value).toBe(DEFAULT_NOTICE);
    expect(discardButton()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy notice' })).toHaveFocus();
  });

  it('shows the API error on the page when a publication is refused (422)', async () => {
    server.use(
      http.post(api('/admin/privacy'), () =>
        apiError(422, 'VALIDATION_ERROR', 'Remove control characters from the privacy notice.'),
      ),
    );
    const { box, user } = await openEditor();
    setText(box, 'Text.');
    await confirmPublish(user);
    expect(await screen.findByText('Not published')).toBeVisible();
    // The client's sentence for the code wins over the server's message (lib/api/errors.ts).
    expect(screen.getByText('Some details are not valid. Check them and try again.')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    // The draft is kept for another try.
    expect(box.value).toBe('Text.');
  });

  it('says the notice could not load, and Try again loads it', async () => {
    let fail = true;
    server.use(
      http.get(api('/admin/privacy'), () =>
        fail ? apiError(500, 'INTERNAL_ERROR', 'Something went wrong.') : undefined,
      ),
    );
    const { user } = renderApp('/admin/privacy', { persona: 'super_admin' });
    expect(
      await screen.findByText("We couldn't load the privacy notice", undefined, WAIT),
    ).toBeVisible();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('textbox', { name: /The notice/ }, WAIT)).toBeVisible();
  });

  it('sends one publication for a double tap on the confirm button', async () => {
    let posts = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/admin/privacy')) {
        posts++;
      }
    });
    const { box, user } = await openEditor();
    setText(box, '## Once\nOnly once.');
    await user.click(publishButton());
    const confirm = within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Publish new version',
    });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByText(/^Published version /);
    server.events.removeAllListeners();
    expect(posts).toBe(1);
    expect(db.privacyVersions).toHaveLength(1);
  });

  it('shows the text it was given as text in the preview, never as HTML', async () => {
    const { box } = await openEditor();
    setText(box, '<img src=x onerror=alert(1)>\n<script>alert(1)</script>');
    expect(within(preview()).getByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(document.querySelector('img[src="x"], main script')).toBeNull();
  });
});

describe('who can open the editor', () => {
  it('an Admin is told "You don\'t have access to this page" and the API is never asked', async () => {
    let asked = false;
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname.endsWith('/admin/privacy')) asked = true;
    });
    const { router } = renderApp('/admin/privacy', { persona: 'admin' });
    expect(
      await screen.findByText("You don't have access to this page", undefined, WAIT),
    ).toBeVisible();
    expect(router.state.location.pathname).toBe('/admin/privacy');
    expect(screen.queryByRole('textbox', { name: /The notice/ })).not.toBeInTheDocument();
    server.events.removeAllListeners();
    expect(asked).toBe(false);
  });

  it.each(['student_approved', 'student_new'] as const)(
    'a student (%s) is sent to their own page',
    async (persona) => {
      const { router } = renderApp('/admin/privacy', { persona });
      await waitFor(() => expect(router.state.location.pathname).not.toBe('/admin/privacy'), WAIT);
      expect(screen.queryByRole('textbox', { name: /The notice/ })).not.toBeInTheDocument();
    },
  );

  it('signed out goes to sign in and comes back after', async () => {
    const { router } = renderApp('/admin/privacy', { persona: 'signed_out' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'), WAIT);
    expect(router.state.location.search).toBe('?next=%2Fadmin%2Fprivacy');
  });
});

/* Super admin raters, 22 Dec 2026 (SA-AND-12, F14, SA-IPH-02/03, V4, SA-AB-09). */
describe('PrivacyEditorPage — raters, 22 Dec 2026', () => {
  afterEach(() => sessionStorage.clear());

  it('nothing published: the built-in notice is published as the first version once edited; then it cannot be published again untouched', async () => {
    const { box, user } = await openEditor();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    setText(box, `${DEFAULT_NOTICE}\n\nUpdated for the new term.`);
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
    await confirmPublish(user);
    expect(
      await screen.findByText(/^Published version .+\. It shows on the privacy notice now\.$/),
    ).toBeVisible();
    expect(db.privacyVersions).toHaveLength(1);
    expect(db.privacyVersions[0].body).toMatch(/^## Who we are\n/);
    expect(db.privacyVersions[0].body).toMatch(/\n\nUpdated for the new term\.$/);
    // The built-in text is the published version now: the raters' rule applies.
    expect(await screen.findByText(/^Version .+, published /)).toBeVisible();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    expect(discardButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('a published version cannot be republished untouched: Publish waits for an edit, and goes off after Discard', async () => {
    publishedElsewhere('## Published\nThe current text.');
    const { box } = await openEditor();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    setText(box, '## Published\nThe current text.\nOne more line.');
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
    fireEvent.click(discardButton());
    expect(box.value).toBe('## Published\nThe current text.');
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('nothing published: putting the built-in text back is not an unsaved change, so leaving is not asked about', async () => {
    const { box, router } = await openEditor();
    setText(box, 'Something else.');
    setText(box, DEFAULT_NOTICE);
    // The built-in text is back as it was: nothing to publish, and nothing to lose by leaving.
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    await router.navigate('/admin');
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('a 30,000-character word cannot push the page sideways', async () => {
    const { box } = await openEditor();
    setText(box, `## Heading\n${'x'.repeat(30_000)}`);
    const edit = screen.getByRole('region', { name: 'Edit' });
    expect(edit.parentElement!.className).toMatch(/grid-cols-\[minmax\(0,1fr\)\]/);
    expect(edit.className).toMatch(/min-w-0/);
    expect(preview().className).toMatch(/min-w-0/);
    expect(preview().querySelector('.wrap-anywhere')).not.toBeNull();
  });

  it('a publish that fails is brought into view and focused', async () => {
    const scrolled: Element[] = [];
    // jsdom has no scrollIntoView, so it is put on for this test and taken off after.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      server.use(http.post(api('/admin/privacy'), () => apiError(500, 'SERVER_ERROR', 'Boom.')));
      const { box, user } = await openEditor();
      setText(box, '## Mine\nMy text.');
      await confirmPublish(user);
      const problem = (await screen.findByText('Not published', {}, WAIT)).closest<HTMLElement>(
        '[tabindex="-1"]',
      )!;
      expect(within(problem).getByRole('alert')).toBeVisible();
      await waitFor(() => expect(problem).toHaveFocus());
      expect(scrolled).toContain(problem);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('leaving with a draft asks first; leaving on purpose drops it', async () => {
    const errors = vi.spyOn(console, 'error');
    const { box, router, user } = await openEditor();
    setText(box, '## Mine\nMy text.');
    await router.navigate('/admin');
    const dialog = await screen.findByRole('alertdialog', { name: 'Leave without saving?' }, WAIT);
    await user.click(within(dialog).getByRole('button', { name: 'Leave without saving' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
    await router.navigate('/admin/privacy');
    const again = await screen.findByRole<HTMLTextAreaElement>(
      'textbox',
      { name: /The notice/ },
      WAIT,
    );
    expect(again.value).toBe(DEFAULT_NOTICE);
    // Leaving went once: no "Invalid blocker state transition" thrown during render (23 Dec 2026).
    expect(blockerErrors(errors)).toEqual([]);
    errors.mockRestore();
  });
});

/** "Invalid blocker state transition" errors React Router logged (a second proceed()). */
function blockerErrors(spy: { mock: { calls: unknown[][] } }) {
  return spy.mock.calls.filter((call) =>
    call.some((arg) =>
      String(arg instanceof Error ? arg.message : arg).includes('Invalid blocker state transition'),
    ),
  );
}

/*
 * Review of #354, 23 Dec 2026 (H1): an edit after a 409 reset the publication, so the stale
 * message went away and Publish came back on with the old version, refused again on every try.
 * The stale message and the disabled Publish now stay until Reload. A publication on its way is
 * never reset by an edit (that dropped its toast and left the page unable to publish again).
 */
describe('PrivacyEditorPage — review of #354, 23 Dec 2026', () => {
  afterEach(() => sessionStorage.clear());

  const STALE = /Someone else published a new privacy notice since you opened this page/;

  /** Holds every `POST /admin/privacy` until `release()`, then the mock API answers it. */
  function holdPublications() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(api('/admin/privacy'), async () => {
        await gate;
        return undefined;
      }),
    );
    return release;
  }

  it('editing after a 409 keeps the message and Publish off; Reload clears it and keeps the edits', async () => {
    const { box, user } = await openEditor();
    setText(box, '## Mine\nMy draft.');
    publishedElsewhere('## Theirs\nTheir text.');
    await confirmPublish(user);
    expect(await screen.findByText(STALE)).toBeVisible();

    setText(box, '## Mine\nMy draft, edited.');
    setText(box, '## Mine\nMy draft, edited again.');
    expect(screen.getByText(STALE)).toBeVisible();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');

    await user.click(screen.getByRole('button', { name: 'Reload the notice' }));
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(box.value).toBe('## Mine\nMy draft, edited again.');
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
    await confirmPublish(user);
    expect(await screen.findByText(/^Published version .*\.2\. It shows/)).toBeVisible();
    expect(db.privacyVersions.at(-1)!.body).toBe('## Mine\nMy draft, edited again.');
  });

  it('after a 409, Discard still knows the page is out of date until Reload', async () => {
    const { box, user } = await openEditor();
    setText(box, '## Mine\nMy draft.');
    publishedElsewhere('## Theirs\nTheir text.');
    await confirmPublish(user);
    await screen.findByText(STALE);
    await user.click(discardButton());
    expect(screen.getByText(STALE)).toBeVisible();
    // The built-in text on screen is not what is published any more: it cannot be published.
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('button', { name: 'Reload the notice' }));
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(box.value).toBe('## Theirs\nTheir text.');
  });

  it('a refusal that is not a 409 (500) is still cleared by the next edit, as before', async () => {
    let fail = true;
    server.use(
      http.post(api('/admin/privacy'), () =>
        fail ? apiError(500, 'SERVER_ERROR', 'Boom.') : undefined,
      ),
    );
    const { box, user } = await openEditor();
    setText(box, '## Mine\nMy text.');
    await confirmPublish(user);
    expect(await screen.findByText('Not published', {}, WAIT)).toBeVisible();
    fail = false;
    setText(box, '## Mine\nMy text, again.');
    expect(screen.queryByText('Not published')).not.toBeInTheDocument();
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
    await confirmPublish(user);
    expect(await screen.findByText(/^Published version /)).toBeVisible();
  });

  it('while a publication is on its way the dialog stays (Esc and Keep editing wait for it)', async () => {
    const release = holdPublications();
    const { box, user } = await openEditor();
    setText(box, '## Mine\nMy text.');
    await confirmPublish(user);
    const dialog = screen.getByRole('alertdialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Publish new version' })).toHaveAttribute(
        'aria-busy',
        'true',
      ),
    );
    await user.keyboard('{Escape}');
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByRole('alertdialog')).toBeVisible();
    release();
    expect(await screen.findByText(/^Published version /)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('an edit while a publication is on its way does not drop it: the toast shows and the next one goes', async () => {
    let posts = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/admin/privacy'))
        posts++;
    });
    const release = holdPublications();
    const { box, user } = await openEditor();
    setText(box, '## One\nFirst.');
    await confirmPublish(user);
    await waitFor(() => expect(posts).toBe(1));
    // Behind the dialog (a script, an extension, assistive tech): the text changes mid-flight.
    setText(box, '## One\nFirst, changed.');
    release();
    expect(await screen.findByText(/^Published version /)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    // Not stuck: the next publication is sent.
    setText(box, '## Two\nSecond.');
    await confirmPublish(user);
    await waitFor(() => expect(posts).toBe(2));
    server.events.removeAllListeners();
    await waitFor(() => expect(db.privacyVersions).toHaveLength(2));
  });

  it('never flashes the "someone else published" message for its own publication', async () => {
    const seen: string[] = [];
    const watcher = new MutationObserver(() => {
      if (STALE.test(document.body.textContent)) seen.push('stale');
    });
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      const { box, user } = await openEditor();
      setText(box, '## Mine\nMy text.');
      await confirmPublish(user);
      expect(await screen.findByText(/^Published version /)).toBeVisible();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    } finally {
      watcher.disconnect();
    }
    expect(seen).toEqual([]);
  });
});
