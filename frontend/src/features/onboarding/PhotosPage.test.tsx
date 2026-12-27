import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { submitOnboarding } from '@/lib/api/endpoints';
import type * as Endpoints from '@/lib/api/endpoints';
import { LATCH_MS } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me } from '@/lib/api/types';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import { clearOnboardingDraft, draftTabId, setDraftStoreForTests, type StoredDraft } from './draft';
import { PhotoError, prepareIdPhoto } from './imagePipeline';
import type * as ImagePipeline from './imagePipeline';
import PhotosPage, { CONSENT_TEXT, RETENTION_TEXT } from './PhotosPage';

// Canvas/HEIC work can't run in jsdom: hand the picked file straight back.
vi.mock('./imagePipeline', async (importOriginal) => ({
  ...(await importOriginal<typeof ImagePipeline>()),
  prepareIdPhoto: vi.fn((file: File) => Promise.resolve(file)),
}));

vi.mock('@/lib/api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof Endpoints>()),
  submitOnboarding: vi.fn(),
}));

const NEW_STUDENT = makeMe({
  id: 'u-new',
  full_name: 'Tanvi Kapoor',
  verification_status: 'PENDING',
  onboarding_complete: false,
  verified_until: null,
});

const jpeg = (name: string) => new File([new Uint8Array(64)], name, { type: 'image/jpeg' });

function renderPhotos(me: Me = NEW_STUDENT) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.me, me);
  const view = renderRoutes(
    [
      { path: '/onboarding/photos', element: <PhotosPage /> },
      { path: '/pending', element: <p>Waiting page</p> },
    ],
    { initialPath: '/onboarding/photos', session: makeSession(me), queryClient },
  );
  return { ...view, queryClient };
}

beforeEach(() => {
  setDraftStoreForTests(null);
  sessionStorage.clear();
  clearOnboardingDraft();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:preview'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  vi.mocked(submitOnboarding).mockReset();
});

describe('PhotosPage (S03)', () => {
  it('is the only onboarding step: no programme or year questions, no terms tick here, no redirect', async () => {
    renderPhotos();
    expect(
      await screen.findByRole('heading', { name: 'Your Ahmedabad University ID card' }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Your programme')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Year you joined AU')).not.toBeInTheDocument();
    expect(screen.queryByText(/programme|admission/i)).not.toBeInTheDocument();
    // The rules come before the photos, on their own page (ADR-014): only the consent box is here.
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    // 21 Dec 2026: a link to the terms replaces the old "you accepted them before" sentence.
    const terms = screen.getByRole('link', { name: 'terms and conditions' });
    expect(terms).toHaveAttribute('href', '/terms');
    expect(terms).toHaveAttribute('target', '_blank');
    expect(terms).toHaveAttribute('rel', 'noopener noreferrer');
    expect(terms.closest('p')).toHaveTextContent(
      'Sending your photos also confirms that you accept the terms and conditions, as you do each time you renew.',
    );
  });

  it('names the University in full and says what the check is for (21 Dec 2026)', () => {
    renderPhotos();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Your Ahmedabad University ID card' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Photograph both sides of your ID card. The Sports Office checks them once to confirm you are a current student or employee.',
      ),
    ).toBeInTheDocument();
    // Never "AU" where a student can read it.
    expect(document.body.textContent).not.toMatch(/\bAU\b/);
  });

  it('shows the three photo tips with the ScanText and SunDim icons', () => {
    renderPhotos();
    const tips = screen.getByRole('region', { name: 'Photo tips' });
    expect(
      within(tips)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['All 4 corners', 'Text readable', 'No glare']);
    const icons = [...tips.querySelectorAll('svg')];
    expect(icons.map((icon) => icon.getAttribute('aria-hidden'))).toEqual(['true', 'true', 'true']);
    expect(icons[0]).toHaveClass('lucide-scan');
    expect(icons[1]).toHaveClass('lucide-scan-text');
    expect(icons[2]).toHaveClass('lucide-sun-dim');
  });

  it('shows two portrait card slots, photo side first', () => {
    renderPhotos();
    const front = screen.getByRole('button', { name: 'Add front side of your ID card' });
    const back = screen.getByRole('button', { name: 'Add back side of your ID card' });
    expect(front.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Photo side')).toBeInTheDocument();
    expect(screen.getByText('Barcode side')).toBeInTheDocument();
  });

  it('highlights the missing photo instead of disabling the button', async () => {
    const user = userEvent.setup();
    renderPhotos();

    expect(screen.getByText('All 4 corners')).toBeInTheDocument();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    expect(
      await screen.findByRole('button', { name: /Retake\s*the front photo/ }),
    ).toBeInTheDocument();
    const consent = screen.getByRole('checkbox', { name: CONSENT_TEXT });
    // Retention in plain words: 6 months after access ends or earlier on request.
    expect(consent).toHaveAccessibleDescription(RETENTION_TEXT);
    expect(RETENTION_TEXT).toMatch(/6 months after your access ends/);
    expect(RETENTION_TEXT).toMatch(/ask the Sports Office to delete them/);
    await user.click(consent);

    const send = screen.getByRole('button', { name: 'Send for approval' });
    expect(send).toBeEnabled();
    await user.click(send);

    expect(screen.getByText('Add a photo of the back of your ID card.')).toBeInTheDocument();
    const backTile = screen.getByRole('button', {
      name: 'Add back side of your ID card',
    });
    expect(backTile).toHaveFocus();
    expect(backTile).toHaveAccessibleDescription('Add a photo of the back of your ID card.');
    expect(submitOnboarding).not.toHaveBeenCalled();
  });

  it('leaves consent unticked, keeps the agreed sentence and opens the notice in a new tab', () => {
    renderPhotos();
    expect(screen.getByRole('checkbox', { name: CONSENT_TEXT })).not.toBeChecked();
    expect(CONSENT_TEXT).toBe(
      'I agree that the Sports Office may keep these photos to verify that I am a current member of Ahmedabad University. They are never shown to other students.',
    );
    const link = screen.getByRole('link', { name: /How we use your data/ });
    expect(link).toHaveAttribute('href', '/privacy');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // A new tab, so the chosen photos are not lost; the screen reader hears that too.
    expect(link).toHaveTextContent('How we use your data (opens in a new tab)');
    expect(within(link).getByText('(opens in a new tab)', { exact: false })).toHaveClass('sr-only');
  });

  it('marks the privacy link with the ShieldCheck icon, hidden from screen readers', () => {
    renderPhotos();
    const icon = screen.getByRole('link', { name: /How we use your data/ }).querySelector('svg');
    expect(icon).toHaveClass('lucide-shield-check');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('has no under-18 wording or link any more: every user is an adult (21 Dec 2026)', () => {
    renderPhotos();
    expect(screen.queryByText(/under 18/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /under 18/i })).not.toBeInTheDocument();
    expect(document.querySelector('a[href*="under-18"]')).toBeNull();
  });

  it('says the photos are used only for this check (RETENTION_TEXT)', () => {
    expect(RETENTION_TEXT).toMatch(/^The photos are used only for this check\./);
  });

  it('keeps photos of a student who is never approved for 6 months after the last upload or rejection (G29)', () => {
    expect(RETENTION_TEXT).toMatch(/6 months after your access ends/);
    expect(RETENTION_TEXT).toMatch(/your last upload or rejection, if your ID is never approved/);
  });

  it('gives the privacy link a 44 px touch target', () => {
    renderPhotos();
    expect(screen.getByRole('link', { name: /How we use your data/ })).toHaveClass('min-h-11');
  });

  it('promises a check within a few days, not 1 working day, beside the Clock icon (13 Dec 2026)', () => {
    renderPhotos();
    const note = screen.getByText('Usually approved within a few days');
    expect(note).toBeInTheDocument();
    const clock = note.querySelector('svg');
    expect(clock).toHaveClass('lucide-clock');
    expect(clock).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByText(/working day/)).not.toBeInTheDocument();
  });

  it('asks for both photos and the consent tick', async () => {
    const user = userEvent.setup();
    renderPhotos();

    await user.click(screen.getByRole('button', { name: 'Send for approval' }));

    expect(screen.getByText('Add a photo of the front of your ID card.')).toBeInTheDocument();
    expect(screen.getByText('Add a photo of the back of your ID card.')).toBeInTheDocument();
    expect(
      screen.getByText('Tick the box to agree before you send your photos.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add front side of your ID card' })).toHaveFocus();
    expect(submitOnboarding).not.toHaveBeenCalled();
  });

  it('sends the consent and both photos, then shows the waiting page', async () => {
    const user = userEvent.setup();
    const pending = { ...NEW_STUDENT, onboarding_complete: true, verification_status: 'PENDING' };
    vi.mocked(submitOnboarding).mockResolvedValue(pending as Me);
    const { queryClient } = renderPhotos();

    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByRole('button', { name: /Retake\s*the back photo/ });
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));

    expect(await screen.findByText('Waiting page')).toBeInTheDocument();
    const sent = vi.mocked(submitOnboarding).mock.calls[0][0];
    expect(Object.keys(sent).sort()).toEqual(['back_image', 'consent', 'front_image']);
    expect(sent.consent).toBe(true);
    expect((sent.front_image as File).name).toBe('front.jpg');
    expect((sent.back_image as File).name).toBe('back.jpg');
    expect(queryClient.getQueryData(queryKeys.me)).toEqual(pending);
  });

  it('keeps the student on the page with a plain message when sending fails', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockRejectedValue(
      new ApiError(400, 'INVALID_ID_CARD_FILE', 'Your photos could not be read.'),
    );
    // A rejected student: details come from the earlier submission, the reason is repeated.
    renderPhotos(
      makeMe({
        id: 'u-rohan',
        verification_status: 'REVOKED',
        rejection: {
          reason_code: 'PHOTO_UNCLEAR',
          message: 'The photo is blurry.',
          rejected_at: '2026-12-10T16:40:00+05:30',
          allow_reupload: true,
        },
      }),
    );

    expect(screen.getByText(/The photo is blurry\./)).toBeInTheDocument();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByRole('button', { name: /Retake\s*the back photo/ });
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));

    // Error on the tiles; both photos are kept for a retake.
    // No side named: both tiles, with the API's words.
    expect(await screen.findAllByText('Your photos could not be read.')).toHaveLength(2);
    expect(screen.getByRole('button', { name: /Retake\s*the front photo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retake\s*the back photo/ })).toBeInTheDocument();
    expect(screen.queryByText('Waiting page')).not.toBeInTheDocument();
  });

  async function fillAndSend(user: ReturnType<typeof userEvent.setup>) {
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByRole('button', { name: /Retake\s*the back photo/ });
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
  }

  it('says the photos did not finish sending and keeps them on a timeout', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockRejectedValue(new ApiError(0, 'TIMEOUT', 'slow'));
    renderPhotos();
    await fillAndSend(user);
    expect(
      await screen.findByText(
        "Your photos didn't finish sending. Check your connection and try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retake\s*the front photo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retake\s*the back photo/ })).toBeInTheDocument();
  });

  it('stays on the page with the server message on INVALID_ONBOARDING', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockRejectedValue(
      new ApiError(400, 'INVALID_ONBOARDING', 'Your ID is already approved.'),
    );
    renderPhotos();
    await fillAndSend(user);
    expect(await screen.findByText("Your photos weren't sent")).toBeInTheDocument();
    expect(screen.getByText('Your ID is already approved.')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Your Ahmedabad University ID card' }),
    ).toBeInTheDocument();
    // The photos stay, so the student does not have to take them again.
    expect(screen.getByRole('button', { name: /Retake\s*the front photo/ })).toBeInTheDocument();
  });

  it("shows the API's busy sentence on a 503, without a reference, and keeps the photos", async () => {
    // All 8 upload slots taken, or the photo check busy past its wait (25 Dec 2026).
    const busy = "We're checking other students' photos right now. Please try again in a minute.";
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockRejectedValue(
      new ApiError(503, 'SERVICE_UNAVAILABLE', busy, undefined, { requestId: 'abcdef0123456789' }),
    );
    renderPhotos();
    await fillAndSend(user);
    expect(await screen.findByText("Your photos weren't sent")).toBeInTheDocument();
    expect(screen.getByText(busy)).toBeInTheDocument();
    expect(screen.queryByText(/The service is busy right now/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Reference:/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retake\s*the front photo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retake\s*the back photo/ })).toBeInTheDocument();
    expect(screen.queryByText('Waiting page')).not.toBeInTheDocument();
  });

  it('does not send the old photo while its retake is still getting ready', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockResolvedValue({ ...NEW_STUDENT, onboarding_complete: true });
    renderPhotos();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('blurry.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByRole('button', { name: /Retake\s*the back photo/ });
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));

    // Retake the front; the new photo takes a while to get ready.
    let finish!: (file: File) => void;
    vi.mocked(prepareIdPhoto).mockImplementationOnce(
      () => new Promise<File>((resolve) => (finish = resolve)),
    );
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('sharp.jpg'));
    expect(await screen.findByText('Getting your photo ready…')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));

    expect(submitOnboarding).not.toHaveBeenCalled();
    const wait = 'This photo is still getting ready. Wait a moment, then try again.';
    expect(screen.getByText(wait)).toBeInTheDocument();

    finish(jpeg('sharp.jpg'));
    expect(
      await screen.findByRole('button', { name: /Retake\s*the front photo/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText(wait)).not.toBeInTheDocument();
    // Past Button's double-tap latch (LATCH_MS) from the first, refused tap.
    await new Promise((resolve) => setTimeout(resolve, LATCH_MS + 50));
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(await screen.findByText('Waiting page')).toBeInTheDocument();
    expect((vi.mocked(submitOnboarding).mock.calls[0][0].front_image as File).name).toBe(
      'sharp.jpg',
    );
  });

  it('refuses to send a photo whose retake failed', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockResolvedValue({ ...NEW_STUDENT, onboarding_complete: true });
    renderPhotos();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByRole('button', { name: /Retake\s*the back photo/ });
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));

    // The retake cannot be read: the old photo it replaced must not be sent.
    vi.mocked(prepareIdPhoto).mockRejectedValueOnce(new Error('unreadable'));
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('broken.jpg'));
    expect(
      await screen.findByText(
        "This photo couldn't be read. Take it again, or choose a JPEG or PNG.",
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(submitOnboarding).not.toHaveBeenCalled();
    // The tile keeps the reason this photo failed, not a generic "not readable".
    expect(
      await screen.findByText(
        "This photo couldn't be read. Take it again, or choose a JPEG or PNG.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('This photo needs to be added again: the last one was not readable.'),
    ).not.toBeInTheDocument();
  });

  it('keeps a specific retake reason on submit instead of overwriting it', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockResolvedValue({ ...NEW_STUDENT, onboarding_complete: true });
    renderPhotos();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByRole('button', { name: /Retake\s*the back photo/ });
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));

    const tooBig = 'This photo is too big. Take a new photo with your phone camera.';
    vi.mocked(prepareIdPhoto).mockRejectedValueOnce(new PhotoError(tooBig));
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('huge.jpg'));
    expect(await screen.findByText(tooBig)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(submitOnboarding).not.toHaveBeenCalled();
    expect(await screen.findByText(tooBig)).toBeInTheDocument();
  });

  it('sends the photos once when Send is tapped twice before the page updates', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockReturnValue(new Promise<Me>(() => {}));
    renderPhotos();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByRole('button', { name: /Retake\s*the back photo/ });
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));

    const send = screen.getByRole('button', { name: 'Send for approval' });
    fireEvent.click(send);
    fireEvent.click(send);

    await waitFor(() => expect(submitOnboarding).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(submitOnboarding).toHaveBeenCalledTimes(1);
  });

  it('lets the student send again after a failed attempt', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding)
      .mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockResolvedValueOnce({ ...NEW_STUDENT, onboarding_complete: true });
    renderPhotos();
    await fillAndSend(user);
    expect(await screen.findByText("Your photos weren't sent")).toBeInTheDocument();

    // Button's double-tap latch (LATCH_MS) ignores taps for 300ms when the failure came back
    // before the button had shown "Sending…"; a person reading the message takes longer.
    await new Promise((resolve) => setTimeout(resolve, LATCH_MS + 50));
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(await screen.findByText('Waiting page')).toBeInTheDocument();
    expect(submitOnboarding).toHaveBeenCalledTimes(2);
  });

  it('says "Sending…" on the button while the photos are on their way', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockReturnValue(new Promise<Me>(() => {}));
    renderPhotos();
    await fillAndSend(user);

    const button = await screen.findByRole('button', { name: 'Sending…' });
    // Busy, not disabled: it keeps focus while the photos go (Button, raters A4 22 Dec 2026).
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('aria-busy', 'true');
  });
});

/*
 * Raters, 22 Dec 2026: the fixed "Send for approval" bar hid the consent error (focus moved, the
 * page did not scroll), and a tab the browser discarded while the camera was open lost the photos.
 */
describe('PhotosPage: errors in view, photos kept across a reload', () => {
  it('scrolls the consent error into view, not just the box, when only the tick is missing', async () => {
    const user = userEvent.setup();
    const scrolled: Element[] = [];
    const scrollIntoView = vi.fn(function (this: Element) {
      scrolled.push(this);
    });
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    renderPhotos();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByRole('button', { name: /Retake\s*the back photo/ });
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    const consent = screen.getByRole('checkbox', { name: CONSENT_TEXT });
    expect(consent).toHaveFocus();
    const error = screen.getByText('Tick the box to agree before you send your photos.');
    expect(scrolled).toContain(error);
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  it('brings back the photos picked on this device before the tab was reloaded', async () => {
    const kept: StoredDraft = {
      userId: NEW_STUDENT.id,
      tabId: draftTabId()!,
      savedAt: Date.now(),
      photos: { front: jpeg('front.jpg') },
    };
    setDraftStoreForTests({
      get: vi.fn(() => Promise.resolve(kept)),
      put: vi.fn(() => Promise.resolve()),
      clear: vi.fn(() => Promise.resolve()),
    });
    renderPhotos();
    expect(
      await screen.findByRole('button', { name: /Retake\s*the front photo/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Add back side of your ID card' }),
    ).toBeInTheDocument();
  });

  it("never shows another student's kept photos", async () => {
    const clear = vi.fn(() => Promise.resolve());
    setDraftStoreForTests({
      get: vi.fn(() =>
        Promise.resolve({
          userId: 'u-someone-else',
          tabId: draftTabId()!,
          savedAt: Date.now(),
          photos: { front: jpeg('front.jpg') },
        }),
      ),
      put: vi.fn(() => Promise.resolve()),
      clear,
    });
    renderPhotos();
    await waitFor(() => expect(clear).toHaveBeenCalled());
    expect(
      screen.getByRole('button', { name: 'Add front side of your ID card' }),
    ).toBeInTheDocument();
  });

  // Review of #354: the copy is for the tab that picked the photos, for an hour at most.
  it.each([
    ['made in another tab (or before the browser was closed)', 'another-tab-000000000000', 0],
    ['older than an hour', 'this tab', 61 * 60_000],
  ])('never shows a kept copy %s, and deletes it', async (_case, tab, ageMs) => {
    const clear = vi.fn(() => Promise.resolve());
    const kept: StoredDraft = {
      userId: NEW_STUDENT.id,
      tabId: tab === 'this tab' ? draftTabId()! : tab,
      savedAt: Date.now() - ageMs,
      photos: { front: jpeg('front.jpg') },
    };
    setDraftStoreForTests({
      get: vi.fn(() => Promise.resolve(kept)),
      put: vi.fn(() => Promise.resolve()),
      clear,
    });
    renderPhotos();
    await waitFor(() => expect(clear).toHaveBeenCalled());
    expect(
      screen.getByRole('button', { name: 'Add front side of your ID card' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retake/ })).not.toBeInTheDocument();
  });

  it('the action bar pads the page by its own height, so a scrolled-to error lands above it', () => {
    const height = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ height: 184 } as DOMRect);
    const position = vi
      .spyOn(window, 'getComputedStyle')
      .mockReturnValue({ position: 'fixed' } as CSSStyleDeclaration);
    const { unmount } = renderPhotos();
    const spacer = document.querySelector<HTMLElement>('[data-action-bar-spacer]')!;
    expect(spacer.style.height).toBe('184px');
    expect(document.documentElement.style.scrollPaddingBottom).toBe('200px');
    unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');
    height.mockRestore();
    position.mockRestore();
  });

  it('on a short screen the bar joins the page: no spacer and no extra padding', () => {
    const position = vi
      .spyOn(window, 'getComputedStyle')
      .mockReturnValue({ position: 'static' } as CSSStyleDeclaration);
    renderPhotos();
    const spacer = document.querySelector<HTMLElement>('[data-action-bar-spacer]')!;
    expect(spacer.style.height).toBe('0px');
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');
    position.mockRestore();
  });
});
