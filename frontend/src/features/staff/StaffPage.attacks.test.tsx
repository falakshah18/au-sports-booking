import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { api, MOCK_CSRF_TOKEN } from '@/mocks/utils';
import { renderApp } from '@/test/app';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  server.events.removeAllListeners();
});
afterAll(() => server.close());
beforeEach(() => resetDb());

function posts() {
  const seen: Array<Record<string, unknown>> = [];
  server.events.on('request:start', async ({ request }) => {
    if (request.method === 'POST' && request.url.endsWith('/admin/staff')) {
      seen.push((await request.clone().json()) as Record<string, unknown>);
    }
  });
  return seen;
}

async function openAdd() {
  const app = renderApp('/admin/staff', { persona: 'super_admin' });
  await screen.findByText('Ravi Kumar');
  await app.user.click(screen.getByRole('button', { name: 'Add staff member' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add staff member' });
  const email = within(dialog).getByLabelText(/Their Ahmedabad University email/);
  return { ...app, dialog, email };
}

describe('Add staff member — hostile emails', () => {
  it.each([
    'meera@gmail.com',
    'meera@ahduni.edu.in.evil.example',
    'meera@ahduni-edu.in',
    'meera@sub.ahduni.edu.in',
    'ahduni.edu.in',
  ])('refuses %s before sending anything', async (value) => {
    const seen = posts();
    const { user, dialog, email } = await openAdd();
    await user.type(email, value);
    await user.click(within(dialog).getByRole('button', { name: 'Add as Admin' }));
    expect(
      within(dialog).getByText(
        "Use their @ahduni.edu.in email. Other Google accounts can't sign in.",
      ),
    ).toBeVisible();
    expect(seen).toEqual([]);
  });

  it('sends a trimmed, lower-cased email as Admin by default, once on a double-click', async () => {
    const seen = posts();
    const { user, dialog, email } = await openAdd();
    await user.type(email, '  Meera.Coach@AHDUNI.EDU.IN  ');
    await user.dblClick(within(dialog).getByRole('button', { name: 'Add as Admin' }));
    expect(await screen.findByText(/Added meera.coach@ahduni.edu.in as Admin/)).toBeVisible();
    expect(seen).toEqual([{ email: 'meera.coach@ahduni.edu.in', role: 'admin' }]);
    expect(db.users.filter((u) => u.email === 'meera.coach@ahduni.edu.in')).toHaveLength(1);
  });

  it('asks for an email when the field is blank', async () => {
    const { user, dialog } = await openAdd();
    await user.click(within(dialog).getByRole('button', { name: 'Add as Admin' }));
    expect(within(dialog).getByText('Enter their Ahmedabad University email.')).toBeVisible();
  });
});

describe('Staff & roles — an Admin cannot reach Super admins', () => {
  it('a forged request to add a Super admin is refused by the API (FORBIDDEN_ROLE)', async () => {
    const app = renderApp('/admin/staff', { persona: 'admin' });
    await screen.findByText('Pooja Desai');
    // No role choice in the UI…
    await app.user.click(screen.getByRole('button', { name: 'Add staff member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add staff member' });
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    // …and the API refuses it even if sent by hand.
    const res = await fetch(new URL('/api/v1/admin/staff', location.href), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': MOCK_CSRF_TOKEN },
      body: JSON.stringify({ email: 'evil.boss@ahduni.edu.in', role: 'super_admin' }),
    });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ error_code: 'FORBIDDEN_ROLE' });
    expect(db.users.some((u) => u.email === 'evil.boss@ahduni.edu.in')).toBe(false);
  });
});

describe('Add staff member — a change typed while the save is on its way', () => {
  it('typing in the email still confirms it and closes the sheet', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sent = 0;
    server.use(
      http.post(api('/admin/staff'), async () => {
        sent += 1;
        await gate;
        return undefined; // fall through to the mock backend
      }),
    );
    const { user, dialog, email } = await openAdd();
    await user.type(email, 'meera.coach@ahduni.edu.in');
    await user.click(within(dialog).getByRole('button', { name: 'Add as Admin' }));
    await waitFor(() => expect(sent).toBe(1));

    // Typing while the POST is on its way must not reset the mutation.
    await user.type(email, '2');

    release();
    expect(await screen.findByText(/Added meera.coach@ahduni.edu.in as Admin/)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent).toBe(1);
  });

  it('keeps the add-staff sheet open on Cancel and Escape while saving', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(api('/admin/staff'), async () => {
        await gate;
        return HttpResponse.json(
          { error_code: 'ALREADY_STAFF', message: 'already' },
          { status: 409 },
        );
      }),
    );
    const { user, dialog, email } = await openAdd();
    await user.type(email, 'meera.coach@ahduni.edu.in');
    const submit = within(dialog).getByRole('button', { name: 'Add as Admin' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    act(() => {
      submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      cancel.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await user.keyboard('{Escape}');
    expect(dialog).toBeVisible();
    release();
    expect(
      await within(dialog).findByText('This person is already on the staff list.'),
    ).toBeVisible();
  });

  it('keeps SuperAdminConfirm open on Go back / Escape while adding a Super admin', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(api('/admin/staff'), async () => {
        await gate;
        return HttpResponse.json(
          { error_code: 'ALREADY_STAFF', message: 'already' },
          { status: 409 },
        );
      }),
    );
    const { user, dialog, email } = await openAdd();
    await user.click(within(dialog).getByRole('radio', { name: /^Super admin/ }));
    await user.type(email, 'meera.boss@ahduni.edu.in');
    await user.click(within(dialog).getByRole('button', { name: 'Add as Super admin' }));
    const confirm = await screen.findByRole('alertdialog');
    const yes = within(confirm).getByRole('button', { name: 'Yes, add as Super admin' });
    const back = within(confirm).getByRole('button', { name: 'Go back' });

    act(() => {
      yes.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      back.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await user.keyboard('{Escape}');
    expect(confirm).toBeVisible();
    release();
    expect(
      await within(dialog).findByText('This person is already on the staff list.'),
    ).toBeVisible();
  });
});
