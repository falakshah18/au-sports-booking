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

/** Locked (decided 16 Dec 2026, #89): always first for students, never in the editor. */
const ELIGIBILITY =
  'Alumni, past students and past faculty are not allowed to play; outside members and family are not allowed to play.';
const EDITABLE = MOCK_TERMS.rules.filter((rule) => rule !== ELIGIBILITY);

function open(persona: 'super_admin' | 'admin' = 'super_admin') {
  return renderApp('/admin/rules', { persona });
}

describe('Rules & regulations', () => {
  it('shows the current rules in the editor and a preview, with Publish off until edited', async () => {
    open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    expect((editor as HTMLTextAreaElement).value).toBe(EDITABLE.join('\n'));
    expect(
      screen.getByText(new RegExp(`Version ${MOCK_TERMS.version} \\(the first version\\)`)),
    ).toBeVisible();
    const preview = screen.getByRole('list', { name: 'Preview of the rules' });
    expect(
      within(preview)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([ELIGIBILITY, ...EDITABLE]);
    expect(screen.getByRole('button', { name: 'Publish new version' })).toBeDisabled();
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
    const preview = screen.getByRole('list', { name: 'Preview of the rules' });
    expect(
      within(preview)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([ELIGIBILITY, 'Wear sportswear.', 'Look after your own equipment.']);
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
    expect(((await served.json()) as { rules: string[] }).rules).toEqual([
      ELIGIBILITY,
      'Wear sportswear.',
    ]);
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
    expect(screen.getByRole('button', { name: 'Publish new version' })).toBeDisabled();
    await user.click(editor);
    await user.paste('x'.repeat(501));
    expect(screen.getByText(/Rule 1 is too long/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Publish new version' })).toBeDisabled();
  });

  it('"Discard changes" goes back to the published text', async () => {
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    await user.type(editor, ' more');
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect((editor as HTMLTextAreaElement).value).toBe(EDITABLE.join('\n'));
  });

  it('shows the eligibility rule as a locked line that cannot be edited or deleted', async () => {
    const { user } = open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    const locked = screen.getByRole('list', { name: 'Rules that are always kept' });
    expect(within(locked).getByRole('listitem')).toHaveTextContent(ELIGIBILITY);
    expect(screen.getByText(/Always shown first\. You can't edit or remove it\./)).toBeVisible();
    expect(within(locked).queryByRole('textbox')).toBeNull();
    expect(within(locked).queryByRole('button')).toBeNull();
    expect((editor as HTMLTextAreaElement).value).not.toContain(ELIGIBILITY);

    // Clearing the editor keeps it in the preview, and it alone can't be published.
    await user.clear(editor);
    const preview = screen.getByRole('list', { name: 'Preview of the rules' });
    expect(
      within(preview)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([ELIGIBILITY]);
    expect(screen.getByRole('button', { name: 'Publish new version' })).toBeDisabled();
  });

  it('does not repeat the locked rule when someone types it into the editor', async () => {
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
    await user.paste(`Be kind.\n${ELIGIBILITY}`);
    const preview = screen.getByRole('list', { name: 'Preview of the rules' });
    expect(
      within(preview)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([ELIGIBILITY, 'Be kind.']);

    await user.click(screen.getByRole('button', { name: 'Publish new version' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Publish new version',
      }),
    );

    expect(await screen.findByText(/Published version 20\d\d-\d\d-\d\d/)).toBeVisible();
    expect(bodies).toEqual([{ rules: ['Be kind.'], based_on_version: MOCK_TERMS.version }]);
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
    expect(screen.getByRole('button', { name: 'Publish new version' })).toBeDisabled();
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
