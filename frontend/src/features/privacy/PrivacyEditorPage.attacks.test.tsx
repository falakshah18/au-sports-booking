import { fireEvent, screen, within } from '@testing-library/react';
import { http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api, apiError } from '@/mocks/utils';
import { renderApp } from '@/test/app';

/*
 * Break-it tests for the privacy notice editor (22 Dec 2026). The API cleans the notice line by
 * line and refuses a control character left inside a line (`clean_text_line`,
 * backend/app/schemas/text.py; `tab-inside-a-line` in backend/tests/unit/test_privacy_schema.py).
 * Text pasted from a document often has tabs inside lines ("Email:<TAB>sports@…"). The preview
 * shows them as spaces, so the editor must send what it shows, not a text the API refuses with a
 * puzzling "write it as plain text".
 */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => resetDb());

/** The API's rule for each line: no control character (category Cc) left inside it. */
// eslint-disable-next-line no-control-regex
const CONTROL_INSIDE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

describe('PrivacyEditorPage: pasted text with tabs', () => {
  it('publishes a notice pasted with tabs inside its lines, as the preview shows it', async () => {
    const sent: string[] = [];
    server.use(
      http.post(api('/admin/privacy'), async ({ request }) => {
        const { body } = (await request.clone().json()) as { body: string };
        sent.push(body);
        if (body.split('\n').some((line) => CONTROL_INSIDE.test(line.trim())))
          return apiError(422, 'VALIDATION_ERROR', 'Write the privacy notice as plain text.');
        return undefined; // the mock API publishes it
      }),
    );
    const { user } = renderApp('/admin/privacy', { persona: 'super_admin' });
    const box = await screen.findByRole<HTMLTextAreaElement>(
      'textbox',
      { name: /The notice/ },
      { timeout: 5_000 },
    );
    fireEvent.change(box, {
      target: { value: '## Contact\nEmail:\tsports@ahduni.edu.in\n-\tAsk at the desk' },
    });
    const preview = within(screen.getByRole('region', { name: 'What everyone sees' }));
    expect(preview.getByRole('heading', { level: 2, name: 'Contact' })).toBeVisible();

    await user.click(
      within(screen.getByRole('main')).getAllByRole('button', { name: 'Publish new version' })[0],
    );
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Publish the new privacy notice?',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Publish new version' }));

    expect(await screen.findByText(/^Published version /, {}, { timeout: 5_000 })).toBeVisible();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBe('## Contact\nEmail: sports@ahduni.edu.in\n- Ask at the desk');
    expect(screen.queryByText('Write the privacy notice as plain text.')).toBeNull();
  });
});
