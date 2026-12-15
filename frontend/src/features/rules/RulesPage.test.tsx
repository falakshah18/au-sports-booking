import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { MOCK_TERMS } from '@/mocks/terms';
import { renderApp } from '@/test/app';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

function open(persona: 'super_admin' | 'reception_admin' = 'super_admin') {
  return renderApp('/admin/rules', { persona });
}

describe('Rules & regulations', () => {
  it('shows the current rules in the editor and a preview, with Publish off until edited', async () => {
    open();
    const editor = await screen.findByRole('textbox', { name: /The rules/ });
    expect((editor as HTMLTextAreaElement).value).toBe(MOCK_TERMS.rules.join('\n'));
    expect(screen.getByText(/Version 2026-12-14 \(the first version\)/)).toBeVisible();
    const preview = screen.getByRole('list', { name: 'Preview of the rules' });
    expect(within(preview).getAllByRole('listitem')).toHaveLength(MOCK_TERMS.rules.length);
    expect(screen.getByRole('button', { name: 'Publish new version' })).toBeDisabled();
  });

  it('is for Super admins only', async () => {
    open('reception_admin');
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
    ).toEqual(['Wear sportswear.', 'Look after your own equipment.']);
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
    expect(bodies).toEqual([{ rules: ['Wear sportswear.'] }]);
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
    expect((editor as HTMLTextAreaElement).value).toBe(MOCK_TERMS.rules.join('\n'));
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
});
