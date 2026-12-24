import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { adminMockTerms, MOCK_TERMS, publishMockTerms, resetMockTerms } from '@/mocks/terms';
import { api } from '@/mocks/utils';
import { mockNow } from '@/mocks/clock';
import { renderApp } from '@/test/app';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
  resetMockTerms();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

/** No rule is locked since #291 (19 Dec 2026, #89): the editor shows every rule. */
const EDITABLE = MOCK_TERMS.rules;

function open(persona: 'super_admin' | 'admin' = 'super_admin') {
  return renderApp('/admin/rules', { persona });
}

/** The preview's rules as students read them, without the drawn "1." numbers. */
function previewRules() {
  const preview = screen.getByRole('list', { name: 'Preview of the rules' });
  return within(preview)
    .getAllByRole('listitem')
    .map((li) => li.lastElementChild?.textContent);
}

describe('Rules & regulations', () => {
  it('shows the current rules in the editor and a preview, with Publish off until edited', async () => {
    open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    expect((editor as HTMLTextAreaElement).value).toBe(EDITABLE.join('\n'));
    expect(
      screen.getByText(new RegExp(`Version ${MOCK_TERMS.version} \\(the first version\\)`)),
    ).toBeVisible();
    expect(previewRules()).toEqual(EDITABLE);
    expect(screen.getByRole('button', { name: 'Publish new version' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('numbers the preview like the student terms page: an <ol>, numbers drawn, no checkmarks', async () => {
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    await user.click(editor);
    await user.paste('Be kind.\nBring water.\nCarry your ID card.');
    const preview = screen.getByRole('list', { name: 'Preview of the rules' });
    expect(preview.tagName).toBe('OL');
    const items = within(preview).getAllByRole('listitem');
    expect(items.map((li) => li.firstElementChild?.textContent)).toEqual(['1.', '2.', '3.']);
    // The number is drawn for the eye; the list itself gives screen readers the count.
    for (const li of items) {
      expect(li.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    }
    expect(preview.querySelector('svg')).toBeNull();
    expect(
      screen.getByText(
        'To book and use the sports facilities on campus, you agree to the following:',
      ),
    ).toBeVisible();
  });

  it('shows hostile rule text in the preview as text, never markup', async () => {
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    await user.click(editor);
    await user.paste('<img src=x onerror="alert(1)"> Be kind.');
    expect(previewRules()).toEqual(['<img src=x onerror="alert(1)"> Be kind.']);
    expect(
      screen.getByRole('list', { name: 'Preview of the rules' }).querySelector('img'),
    ).toBeNull();
  });

  it('is for Super admins only', async () => {
    open('admin');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /The rules/ })).toBeNull());
    expect(screen.queryByRole('heading', { name: 'Rules & regulations' })).toBeNull();
  });

  it('previews what the student will read as the text changes', async () => {
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    await user.type(editor, 'Wear sportswear.{Enter}{Enter}Look after your own equipment.');
    expect(previewRules()).toEqual(['Wear sportswear.', 'Look after your own equipment.']);
  });

  it('asks first, publishes a new version, and the students are served it', async () => {
    const bodies: unknown[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/admin/terms')) {
        void request
          .clone()
          .json()
          .then((body) => bodies.push(body));
      }
    });
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    await user.type(editor, 'Wear sportswear.');
    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/Every student will see the agreement again/)).toBeVisible();
    expect(bodies).toEqual([]);

    await user.click(within(dialog).getByRole('button', { name: 'Publish new version' }));

    expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
    expect(bodies).toEqual([{ rules: ['Wear sportswear.'], based_on_version: MOCK_TERMS.version }]);
    expect(db.audit.some((entry) => entry.action_type === 'TERMS_PUBLISHED')).toBe(true);
    const served = await fetch('/api/v1/terms');
    expect(((await served.json()) as { rules: string[] }).rules).toEqual(['Wear sportswear.']);
  });

  it('"Keep editing" sends nothing', async () => {
    const seen: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST') seen.push(request.url);
    });
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.type(editor, '{Enter}Extra rule.');
    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(seen).toEqual([]);
  });

  it('will not publish an empty list or a rule over 500 characters', async () => {
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    expect(await screen.findByText('Write at least one rule.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Publish new version' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.click(editor);
    await user.paste('x'.repeat(501));
    expect(screen.getByText(/Rule 1 is too long/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Publish new version' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('"Discard changes" goes back to the published text', async () => {
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.type(editor, ' more');
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect((editor as HTMLTextAreaElement).value).toBe(EDITABLE.join('\n'));
    expect(screen.getByRole('heading', { level: 1, name: 'Rules & regulations' })).toHaveFocus();
  });

  it('shows the sports rules in the default text, with no alumni sentence and no locked rules', async () => {
    open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    const text = (editor as HTMLTextAreaElement).value;
    // The Sports Handbook 2026-27 rules (21 Dec 2026).
    expect(text).toContain('Wear proper sports attire and suitable sports shoes.');
    expect(text).toContain('Use facilities and equipment with care.');
    expect(text).not.toMatch(/alumni/i);
    expect(screen.queryByRole('list', { name: 'Rules that are always kept' })).toBeNull();
  });

  it('publishes exactly what is typed when the first rule is replaced, adding nothing in front', async () => {
    const bodies: unknown[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/admin/terms')) {
        void request
          .clone()
          .json()
          .then((body) => bodies.push(body));
      }
    });
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    await user.click(editor);
    await user.paste('Be kind.\nWear sportswear when you play.');
    expect(previewRules()).toEqual(['Be kind.', 'Wear sportswear when you play.']);

    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );

    expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
    expect(bodies).toEqual([
      {
        rules: ['Be kind.', 'Wear sportswear when you play.'],
        based_on_version: MOCK_TERMS.version,
      },
    ]);
  });

  it('still shows a locked line above the editor if the API ever sends one', async () => {
    const locked = 'Keep the court clean.';
    server.use(
      http.get(api('/admin/terms'), () =>
        HttpResponse.json({ ...adminMockTerms(), locked_rules: [locked] }),
      ),
    );
    open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    const list = screen.getByRole('list', { name: 'Rules that are always kept' });
    expect(within(list).getByRole('listitem')).toHaveTextContent(locked);
    expect((editor as HTMLTextAreaElement).value).not.toContain(locked);
  });

  it('names a rule pasted with a tab instead of sending it to be refused', async () => {
    const seen: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST') seen.push(request.url);
    });
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    await user.click(editor);
    await user.paste('Bring water.\n1.\tWear sportswear.');
    expect(
      screen.getByText(
        'Rule 2 has a hidden character that is not plain text (such as a tab). Retype that rule.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Publish new version' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(seen).toEqual([]);
  });

  it('sends one publication for a double click on the confirm button', async () => {
    const posts: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST') posts.push(request.url);
    });
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.type(editor, '{Enter}Double click rule.');
    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    const dialog = await screen.findByRole('alertdialog');

    const confirm = within(dialog).getByRole('button', { name: 'Publish new version' });
    // Two clicks before React re-renders the button as loading (a fast double tap on a phone).
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
    expect(posts).toHaveLength(1);
  });

  it('says someone else published first, keeps the draft and publishes it after a reload', async () => {
    const bodies: unknown[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/admin/terms')) {
        void request
          .clone()
          .json()
          .then((body) => bodies.push(body));
      }
    });
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    await user.type(editor, 'My draft rule.');
    // Another Super admin publishes from a second tab while this draft is open.
    const other = publishMockTerms(['Their rule.'], 'Sonia Mehta', mockNow());

    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );

    const warning = await screen.findByText(
      'Someone else published new rules since you opened this page. Reload to see them; your changes stay in the editor.',
    );
    expect(warning).toBeVisible();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/Published version/)).toBeNull();
    expect((editor as HTMLTextAreaElement).value).toBe('My draft rule.');
    expect(adminMockTerms().rules).toEqual(['Their rule.']);

    await user.click(screen.getByRole('button', { name: 'Reload the rules' }));

    expect(
      await screen.findByText(new RegExp(`Version ${other.version}, published .* by Sonia Mehta`)),
    ).toBeVisible();
    expect((editor as HTMLTextAreaElement).value).toBe('My draft rule.');
    expect(
      screen.queryByText(/Someone else published new rules since you opened this page/),
    ).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );
    expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
    expect(bodies).toEqual([
      { rules: ['My draft rule.'], based_on_version: MOCK_TERMS.version },
      { rules: ['My draft rule.'], based_on_version: other.version },
    ]);
  });

  it('says the rules are unchanged when another tab already published the same text', async () => {
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    await user.type(editor, 'Same rule.');
    publishMockTerms(['Same rule.'], 'Sonia Mehta', mockNow());
    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );

    expect(
      await screen.findByText('The rules are unchanged, so nothing was published.'),
    ).toBeVisible();
    expect(screen.queryByText(/Published version/)).toBeNull();
  });

  it('says the rules are unchanged when the API published nothing (200)', async () => {
    // e.g. text that differs only in Unicode form from the published rules.
    server.use(http.post(api('/admin/terms'), () => HttpResponse.json(adminMockTerms())));
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.type(editor, '{Enter}Extra rule.');
    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );

    expect(
      await screen.findByText('The rules are unchanged, so nothing was published.'),
    ).toBeVisible();
    expect(screen.queryByText(/Published version/)).toBeNull();
  });
});

/* Super admin raters, 22 Dec 2026. */
describe('Rules & regulations — raters, 22 Dec 2026', () => {
  afterEach(() => sessionStorage.clear());

  it('a long word or link cannot push the page sideways (columns shrink, words wrap)', async () => {
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.clear(editor);
    await user.click(editor);
    await user.paste(`See https://example.com/${'a'.repeat(400)}`);
    const editSection = screen.getByRole('region', { name: 'Edit' });
    expect(editSection.parentElement!.className).toMatch(/grid-cols-\[minmax\(0,1fr\)\]/);
    expect(editSection.parentElement!.className).toMatch(/lg:grid-cols-2/);
    expect(editSection.className).toMatch(/min-w-0/);
    const preview = screen.getByRole('list', { name: 'Preview of the rules' });
    const item = within(preview).getAllByRole('listitem')[0];
    expect(item.className).toMatch(/grid-cols-\[1\.75rem_minmax\(0,1fr\)\]/);
    expect(item.lastElementChild!.className).toMatch(/wrap-anywhere/);
  });

  it('a publish that fails brings its message into view and focuses it (it was off screen on phones)', async () => {
    const scrolled: Element[] = [];
    // jsdom has no scrollIntoView, so it is put on for this test and taken off after.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    try {
      server.use(
        http.post(api('/admin/terms'), () =>
          HttpResponse.json(
            { error_code: 'SERVER_ERROR', message: 'Something went wrong.', request_id: 'r1' },
            { status: 500 },
          ),
        ),
      );
      const { user } = open();
      const editor = await screen.findByRole('textbox', { name: /The rules/ });
      await user.type(editor, '{enter}Bring water.');
      await user.click(screen.getByRole('button', { name: 'Publish new version' }));
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: 'Publish new version' }));
      const problem = (await screen.findByText('Not published')).closest<HTMLElement>(
        '[tabindex="-1"]',
      )!;
      expect(within(problem).getByRole('alert')).toBeVisible();
      await waitFor(() => expect(problem).toHaveFocus());
      expect(scrolled).toContain(problem);
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it('leaving with an unsaved draft asks first, and Keep editing keeps it', async () => {
    const { user, router } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.type(editor, '{enter}Bring water.');
    await router.navigate('/admin');
    const dialog = await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    expect(dialog).toHaveTextContent('Your changes to the rules & regulations are not saved.');
    await user.click(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(router.state.location.pathname).toBe('/admin/rules');
    expect((editor as HTMLTextAreaElement).value).toMatch(/Bring water\.$/);
  });

  it('the draft survives the page going away (session ended, tab reloaded) and comes back', async () => {
    const { user, router, unmount } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.type(editor, '{enter}Bring water.');
    // The 401 handler's redirect is not held by the leave guard.
    await router.navigate('/login?next=%2Fadmin%2Frules', { replace: true });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    unmount();
    open();
    const again = await screen.findByRole('textbox', { name: /The rules/ });
    expect((again as HTMLTextAreaElement).value).toMatch(/Bring water\.$/);
    expect(screen.getByText(/We kept the changes you hadn.t published/)).toBeVisible();
  });

  it('the preview uses the student page font, so it reads as students see it', async () => {
    open();
    const preview = await screen.findByRole('list', { name: 'Preview of the rules' });
    expect(preview.closest('.font-au-body')).not.toBeNull();
  });
});

/*
 * Review of #354, 23 Dec 2026 (H1): an edit after a 409 reset the publication, so the stale
 * message went away and Publish came back on with the old version, refused again on every try.
 * The stale message and the disabled Publish now stay until Reload. A publication on its way is
 * never reset by an edit (that dropped its toast and left the page unable to publish again).
 */
describe('Rules & regulations — review of #354, 23 Dec 2026', () => {
  afterEach(() => sessionStorage.clear());

  const STALE = /Someone else published new rules since you opened this page/;
  const publishButton = () =>
    within(screen.getByRole('main')).getByRole('button', { name: 'Publish new version' });
  const setText = (editor: HTMLElement, text: string) =>
    fireEvent.change(editor, { target: { value: text } });

  async function confirmPublish(user: ReturnType<typeof open>['user']) {
    await user.click(publishButton());
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );
  }

  /** Holds every `POST /admin/terms` until `release()`, then the mock API answers it. */
  function holdPublications() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(api('/admin/terms'), async () => {
        await gate;
        return undefined;
      }),
    );
    return release;
  }

  it('editing after a 409 keeps the message and Publish off; Reload clears it and keeps the edits', async () => {
    const { user } = open();
    const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The rules/ });
    setText(editor, 'My draft rule.');
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await confirmPublish(user);
    expect(await screen.findByText(STALE)).toBeVisible();

    setText(editor, 'My draft rule, edited.');
    setText(editor, 'My draft rule, edited.\nAnd one more.');
    expect(screen.getByText(STALE)).toBeVisible();
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');

    await user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(editor.value).toBe('My draft rule, edited.\nAnd one more.');
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
    await confirmPublish(user);
    expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
    expect(adminMockTerms().rules).toEqual(['My draft rule, edited.', 'And one more.']);
  });

  it('after a 409, Discard still knows the page is out of date until Reload', async () => {
    const { user } = open();
    const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The rules/ });
    setText(editor, 'My draft rule.');
    publishMockTerms(['Their rule.'], 'Ravi Kumar', mockNow());
    await confirmPublish(user);
    await screen.findByText(STALE);
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByText(STALE)).toBeVisible();
    setText(editor, 'Another try.');
    expect(publishButton()).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('button', { name: 'Reload the rules' }));
    await waitFor(() => expect(screen.queryByText(STALE)).not.toBeInTheDocument());
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
  });

  it('a refusal that is not a 409 (500) is still cleared by the next edit, as before', async () => {
    let fail = true;
    server.use(
      http.post(api('/admin/terms'), () =>
        fail
          ? HttpResponse.json(
              { error_code: 'SERVER_ERROR', message: 'Something went wrong.', request_id: 'r1' },
              { status: 500 },
            )
          : undefined,
      ),
    );
    const { user } = open();
    const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The rules/ });
    setText(editor, 'Bring water.');
    await confirmPublish(user);
    expect(await screen.findByText('Not published')).toBeVisible();
    fail = false;
    setText(editor, 'Bring water and a towel.');
    expect(screen.queryByText('Not published')).not.toBeInTheDocument();
    expect(publishButton()).not.toHaveAttribute('aria-disabled');
    await confirmPublish(user);
    expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
  });

  it('while a publication is on its way the dialog stays (Esc and Keep editing wait for it)', async () => {
    const release = holdPublications();
    const { user } = open();
    const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The rules/ });
    setText(editor, 'Bring water.');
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
    expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('an edit while a publication is on its way does not drop it: the toast shows and the next one goes', async () => {
    const posts: unknown[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/admin/terms'))
        posts.push(request.url);
    });
    const release = holdPublications();
    const { user } = open();
    const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: /The rules/ });
    setText(editor, 'Bring water.');
    await confirmPublish(user);
    await waitFor(() => expect(posts).toHaveLength(1));
    // Behind the dialog (a script, an extension, assistive tech): the text changes mid-flight.
    setText(editor, 'Bring water and a towel.');
    release();
    expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    // Not stuck: the next publication is sent.
    setText(editor, 'Bring water and a towel.\nBe kind.');
    await confirmPublish(user);
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(await screen.findAllByText(/Published version 20\d\d-\d\d-\d\d/)).not.toHaveLength(0);
  });

  it('never flashes the "someone else published" message for its own publication', async () => {
    const seen: string[] = [];
    const watcher = new MutationObserver(() => {
      if (STALE.test(document.body.textContent)) seen.push('stale');
    });
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      const { user } = open();
      const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', {
        name: /The rules/,
      });
      setText(editor, 'Bring water.');
      await confirmPublish(user);
      expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    } finally {
      watcher.disconnect();
    }
    expect(seen).toEqual([]);
  });
});
