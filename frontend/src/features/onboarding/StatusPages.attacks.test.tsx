import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me } from '@/lib/api/types';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import type * as ImagePipeline from './imagePipeline';
import PhotosPage from './PhotosPage';
import RejectedPage from './RejectedPage';

/*
 * Break it: the rejection reason is free text typed by staff and shown to the student on the
 * "not accepted" notice and again on the photos page. A long unbroken string (a pasted link, an
 * ID number run, a key held down) must wrap on a 360 px phone; HTML must stay text; right-to-left
 * and emoji text must keep its own direction; and a reason of only spaces shows nothing.
 */
vi.mock('./imagePipeline', async (importOriginal) => ({
  ...(await importOriginal<typeof ImagePipeline>()),
  prepareIdPhoto: vi.fn(),
}));

function revoked(message: string, allow_reupload = true): Me {
  return makeMe({
    id: 'u-rohan',
    verification_status: 'REVOKED',
    rejection: {
      reason_code: 'OTHER',
      message,
      rejected_at: '2026-12-10T16:40:00+05:30',
      allow_reupload,
    },
  });
}

function renderAt(path: '/rejected' | '/onboarding/photos', me: Me) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.me, me);
  return renderRoutes(
    [
      { path: '/rejected', element: <RejectedPage /> },
      { path: '/onboarding/photos', element: <PhotosPage /> },
    ],
    { initialPath: path, session: makeSession(me), queryClient },
  );
}

const LONG = `https://drive.example/${'x'.repeat(400)}`;
const HTML = '<img src=x onerror=alert(1)><a href="javascript:alert(1)">tap</a>';
const RTL = 'الصورة غير واضحة 🏸 Please retake';

/** The element on the page that holds the staff message (in quotes on the photos page). */
function reasonOn(path: '/rejected' | '/onboarding/photos', text: string): HTMLElement {
  return path === '/rejected'
    ? within(screen.getByRole('figure')).getByText(text)
    : screen.getByText(`\u201c${text}\u201d`);
}

/** The nearest box that lets long words break anywhere. */
const wrapBox = (el: HTMLElement) => el.closest('[class~="[overflow-wrap:anywhere]"]');

describe.each(['/rejected', '/onboarding/photos'] as const)('the staff reason on %s', (path) => {
  it('wraps a 400-character unbroken string instead of pushing the page sideways', () => {
    renderAt(path, revoked(LONG));
    expect(wrapBox(reasonOn(path, LONG))).not.toBeNull();
  });

  it('shows HTML as text, never as elements', () => {
    renderAt(path, revoked(HTML));
    expect(reasonOn(path, HTML)).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });

  it('lets right-to-left and emoji text set its own direction', () => {
    renderAt(path, revoked(RTL));
    expect(reasonOn(path, RTL)).toHaveAttribute('dir', 'auto');
  });

  it('shows no empty quote for a reason of only spaces and line breaks', () => {
    renderAt(path, revoked(' \n\t '));
    expect(screen.queryByRole('figure')).not.toBeInTheDocument();
    expect(screen.queryByText(/Sports Office said/i)).not.toBeInTheDocument();
    expect(screen.queryByText('\u201c\u201d')).not.toBeInTheDocument();
  });
});

describe('the reason on the photos page', () => {
  it('names the Sports Office with capitals, as everywhere else', () => {
    renderAt('/onboarding/photos', revoked('The photo is blurry.'));
    expect(screen.getByText('Sports Office said:')).toBeInTheDocument();
    expect(screen.queryByText(/Sports office said/)).not.toBeInTheDocument();
  });

  it('is not repeated for a student who was never rejected', () => {
    renderAt('/onboarding/photos', makeMe({ verification_status: 'PENDING', rejection: null }));
    expect(screen.queryByText(/Sports Office said/i)).not.toBeInTheDocument();
  });
});

describe('the visit-the-office notice', () => {
  it('keeps a long reason inside the sheet and still offers no upload', () => {
    renderAt('/rejected', revoked(LONG, false));
    expect(wrapBox(within(screen.getByRole('figure')).getByText(LONG))).not.toBeNull();
    expect(document.querySelector('a[href="/onboarding/photos"]')).toBeNull();
  });
});
