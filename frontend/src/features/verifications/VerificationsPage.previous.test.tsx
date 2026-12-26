import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { PERSONAS, setPersonaId } from '@/mocks/personas';
import { findUser, toMe } from '@/mocks/rules';
import { ensureMockCsrfCookie } from '@/mocks/utils';
import { autoLoadIdPhotos } from '@/test/autoLoadIdPhotos';
import { createTestQueryClient, makeSession, renderRoutes } from '@/test/utils';
import VerificationsPage from './VerificationsPage';

autoLoadIdPhotos();

/* G16 (#43): a re-applying student's earlier rejection or stopped-access reason, read-only. */
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  resetDb();
  ensureMockCsrfCookie();
});

function renderAt(width: number) {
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
  const userId = PERSONAS.find((p) => p.id === 'admin')!.userId!;
  renderRoutes([{ path: '/admin/verifications', element: <VerificationsPage /> }], {
    initialPath: '/admin/verifications',
    session: makeSession(toMe(findUser(userId)!)),
    queryClient: createTestQueryClient(),
  });
  return userEvent.setup();
}

/** Riya re-applied after a rejection: still PENDING, the earlier reason kept for the approver. */
function riyaReApplied() {
  Object.assign(findUser('u-riya')!, {
    rejection_reason: 'The back photo was blurry.',
    rejection_code: 'PHOTO_UNCLEAR',
    rejected_at: '2026-12-10T16:40:00+05:30',
    rejected_by_name: 'Pooja Desai',
    is_resubmission: true,
  });
}

describe('ID checks — "Last time" for a student who re-applies (G16)', () => {
  it('desktop: shows the earlier reason, who gave it, read-only', async () => {
    riyaReApplied();
    renderAt(1440);
    const panel = (await screen.findByRole('heading', { level: 2, name: 'Riya Shah' })).closest(
      'section',
    )!;
    const note = within(panel).getByText(/Last time:/);
    expect(note).toHaveTextContent('Last time: “The back photo was blurry.”');
    expect(note).toHaveTextContent(/Pooja Desai/);
    expect(within(panel).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('mobile: shows it too', async () => {
    riyaReApplied();
    renderAt(375);
    expect(await screen.findByRole('heading', { level: 2, name: 'Riya Shah' })).toBeVisible();
    expect(screen.getByText(/Last time: “The back photo was blurry.”/)).toBeInTheDocument();
  });

  it('says nothing for a student who was never turned down', async () => {
    renderAt(1440);
    expect(await screen.findByRole('heading', { level: 2, name: 'Riya Shah' })).toBeVisible();
    expect(screen.queryByText(/Last time:/)).not.toBeInTheDocument();
  });
});
