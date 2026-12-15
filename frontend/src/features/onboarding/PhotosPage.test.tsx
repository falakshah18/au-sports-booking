import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { submitOnboarding } from '@/lib/api/endpoints';
import type * as Endpoints from '@/lib/api/endpoints';
import { ApiError } from '@/lib/api/client';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me } from '@/lib/api/types';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import { clearOnboardingDraft, saveDetailsDraft } from './draft';
import { prepareIdPhoto } from './imagePipeline';
import type * as ImagePipeline from './imagePipeline';
import PhotosPage, { CONSENT_TEXT, RETENTION_TEXT, TERMS_TEXT, UNDER_18_TEXT } from './PhotosPage';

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
  program: null,
  admission_year: null,
  graduation_year: null,
  verified_until: null,
});

const jpeg = (name: string) => new File([new Uint8Array(64)], name, { type: 'image/jpeg' });

function renderPhotos(me: Me = NEW_STUDENT) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.me, me);
  const view = renderRoutes(
    [
      { path: '/onboarding/photos', element: <PhotosPage /> },
      { path: '/onboarding/details', element: <p>Details step</p> },
      { path: '/pending', element: <p>Waiting page</p> },
    ],
    { initialPath: '/onboarding/photos', session: makeSession(me), queryClient },
  );
  return { ...view, queryClient };
}

beforeEach(() => {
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
  it('sends students who skipped step 1 back to it', async () => {
    renderPhotos();
    expect(await screen.findByText('Details step')).toBeInTheDocument();
  });

  it('sends a student with no graduation year on file back to step 1 (13 Dec 2026)', async () => {
    renderPhotos(
      makeMe({
        verification_status: 'EXPIRED',
        program: { id: 1, name: 'BTech' },
        admission_year: 2022,
        graduation_year: null,
      }),
    );
    expect(await screen.findByText('Details step')).toBeInTheDocument();
  });

  it('highlights the missing photo instead of disabling the button', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    renderPhotos();

    expect(screen.getByText('All 4 corners')).toBeInTheDocument();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    expect(await screen.findByText('Front added')).toBeInTheDocument();
    const consent = screen.getByRole('checkbox', { name: CONSENT_TEXT });
    // Retention in plain words: 6 months after access ends or earlier on request.
    expect(consent).toHaveAccessibleDescription(`${RETENTION_TEXT} ${UNDER_18_TEXT}`);
    expect(RETENTION_TEXT).toMatch(/6 months after your access ends/);
    expect(RETENTION_TEXT).toMatch(/ask the sports office to delete them/);
    await user.click(consent);

    const send = screen.getByRole('button', { name: 'Send for approval' });
    expect(send).toBeEnabled();
    await user.click(send);

    expect(screen.getByText('Add a photo of the back of your ID card.')).toBeInTheDocument();
    const backTile = screen.getByRole('button', { name: /Take a photo of the back/ });
    expect(backTile).toHaveFocus();
    expect(backTile).toHaveAccessibleDescription('Add a photo of the back of your ID card.');
    expect(submitOnboarding).not.toHaveBeenCalled();
  });

  it('leaves consent unticked, keeps the agreed sentence and opens the notice in a new tab', () => {
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    renderPhotos();
    expect(screen.getByRole('checkbox', { name: CONSENT_TEXT })).not.toBeChecked();
    expect(CONSENT_TEXT).toBe(
      'I agree that AU sports staff can keep these photos to confirm who I am. They are never shown to other students.',
    );
    const link = screen.getByRole('link', { name: /How we use your data/ });
    expect(link).toHaveAttribute('href', '/privacy');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('covers students under 18 in the consent and points them to the notice (H5)', () => {
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    renderPhotos();
    const consent = screen.getByRole('checkbox', { name: CONSENT_TEXT });
    expect(consent).toHaveAccessibleDescription(`${RETENTION_TEXT} ${UNDER_18_TEXT}`);
    expect(UNDER_18_TEXT).toMatch(/under 18/);
    const link = screen.getByRole('link', { name: /If you are under 18/ });
    expect(link).toHaveAttribute('href', '/privacy#under-18');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('keeps photos of a student who is never approved for 6 months after the last upload or rejection (G29)', () => {
    expect(RETENTION_TEXT).toMatch(/6 months after your access ends/);
    expect(RETENTION_TEXT).toMatch(/your last upload or rejection, if your ID is never approved/);
  });

  it('gives the notice links a 44 px touch target', () => {
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    renderPhotos();
    for (const name of [/How we use your data/, /If you are under 18/]) {
      expect(screen.getByRole('link', { name })).toHaveClass('min-h-11');
    }
  });

  it('promises a check within a few days, not 1 working day (13 Dec 2026)', () => {
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    renderPhotos();
    expect(screen.getByText('Usually approved within a few days')).toBeInTheDocument();
    expect(screen.queryByText(/working day/)).not.toBeInTheDocument();
  });

  it('asks for both photos and the consent tick', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    renderPhotos();

    await user.click(screen.getByRole('button', { name: 'Send for approval' }));

    expect(screen.getByText('Add a photo of the front of your ID card.')).toBeInTheDocument();
    expect(screen.getByText('Add a photo of the back of your ID card.')).toBeInTheDocument();
    expect(
      screen.getByText('Tick the box to agree before you send your photos.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Tick the box to accept the terms before you send your photos.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Take a photo of the front/ })).toHaveFocus();
    expect(submitOnboarding).not.toHaveBeenCalled();
  });

  it('does not send until the terms are ticked, even with photos and consent', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    renderPhotos();

    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByText('Back added');
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));

    expect(
      screen.getByText('Tick the box to accept the terms before you send your photos.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: TERMS_TEXT })).toHaveFocus();
    expect(submitOnboarding).not.toHaveBeenCalled();
  });

  it('sends the details and both photos, then shows the waiting page', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    const pending = { ...NEW_STUDENT, onboarding_complete: true, verification_status: 'PENDING' };
    vi.mocked(submitOnboarding).mockResolvedValue(pending as Me);
    const { queryClient } = renderPhotos();

    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByText('Back added');
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    await user.click(screen.getByRole('checkbox', { name: TERMS_TEXT }));
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));

    expect(await screen.findByText('Waiting page')).toBeInTheDocument();
    expect(submitOnboarding).toHaveBeenCalledWith(
      expect.objectContaining({
        program_id: 1,
        admission_year: 2024,
        graduation_year: 2028,
        consent: true,
        terms_version: '2026-12-14',
      }),
    );
    const sent = vi.mocked(submitOnboarding).mock.calls[0][0];
    expect((sent.front_image as File).name).toBe('front.jpg');
    expect((sent.back_image as File).name).toBe('back.jpg');
    expect(queryClient.getQueryData(queryKeys.me)).toEqual(pending);
  });

  it('keeps the student on the page with a plain message when sending fails', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockRejectedValue(
      new ApiError(400, 'INVALID_ID_CARD_FILE', 'bad file'),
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
    await screen.findByText('Back added');
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    // A rejected first registration already agreed to the terms when it was sent (#150).
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));

    // Error on the tiles; both photos are kept for a retake.
    expect(
      await screen.findAllByText('Please upload a JPEG, PNG or WebP photo under 5 MB.'),
    ).toHaveLength(2);
    expect(screen.getByText('Front added')).toBeInTheDocument();
    expect(screen.getByText('Back added')).toBeInTheDocument();
    expect(screen.queryByText('Waiting page')).not.toBeInTheDocument();
  });

  async function fillAndSend(user: ReturnType<typeof userEvent.setup>) {
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByText('Back added');
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    await user.click(screen.getByRole('checkbox', { name: TERMS_TEXT }));
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
  }

  it('says the photos did not finish sending and keeps them on a timeout', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    vi.mocked(submitOnboarding).mockRejectedValue(new ApiError(0, 'TIMEOUT', 'slow'));
    renderPhotos();
    await fillAndSend(user);
    expect(
      await screen.findByText(
        "Your photos didn't finish sending. Check your connection and try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Front added')).toBeInTheDocument();
    expect(screen.getByText('Back added')).toBeInTheDocument();
  });

  it('goes back to step 1 with the message on INVALID_ONBOARDING', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    vi.mocked(submitOnboarding).mockRejectedValue(
      new ApiError(400, 'INVALID_ONBOARDING', 'Choose the year you joined AU.'),
    );
    renderPhotos();
    await fillAndSend(user);
    expect(await screen.findByText('Details step')).toBeInTheDocument();
  });

  it('does not send the old photo while its retake is still getting ready', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    vi.mocked(submitOnboarding).mockResolvedValue({ ...NEW_STUDENT, onboarding_complete: true });
    renderPhotos();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('blurry.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByText('Back added');
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    await user.click(screen.getByRole('checkbox', { name: TERMS_TEXT }));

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
    expect(await screen.findByText('Front added')).toBeInTheDocument();
    expect(screen.queryByText(wait)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(await screen.findByText('Waiting page')).toBeInTheDocument();
    expect((vi.mocked(submitOnboarding).mock.calls[0][0].front_image as File).name).toBe(
      'sharp.jpg',
    );
  });

  it('sends the photos once when Send is tapped twice before the page updates', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    vi.mocked(submitOnboarding).mockReturnValue(new Promise<Me>(() => {}));
    renderPhotos();
    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByText('Back added');
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    await user.click(screen.getByRole('checkbox', { name: TERMS_TEXT }));

    const send = screen.getByRole('button', { name: 'Send for approval' });
    fireEvent.click(send);
    fireEvent.click(send);

    await waitFor(() => expect(submitOnboarding).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(submitOnboarding).toHaveBeenCalledTimes(1);
  });

  it('lets the student send again after a failed attempt', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    vi.mocked(submitOnboarding)
      .mockRejectedValueOnce(new ApiError(0, 'NETWORK_ERROR', 'offline'))
      .mockResolvedValueOnce({ ...NEW_STUDENT, onboarding_complete: true });
    renderPhotos();
    await fillAndSend(user);
    expect(await screen.findByText("Your photos weren't sent")).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Send for approval' }));
    expect(await screen.findByText('Waiting page')).toBeInTheDocument();
    expect(submitOnboarding).toHaveBeenCalledTimes(2);
  });

  it('keeps the photo consent word for word and asks for the terms in a box of their own', () => {
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    renderPhotos();

    // #103: the consent sentence stays exactly as written; G27: the terms have their own tick.
    expect(CONSENT_TEXT).toBe(
      'I agree that AU sports staff can keep these photos to confirm who I am. They are never shown to other students.',
    );
    expect(TERMS_TEXT).toBe('I have read and agree to the terms and conditions.');
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    const terms = screen.getByRole('checkbox', { name: TERMS_TEXT });
    expect(terms).not.toBeChecked();
    const link = screen.getByRole('link', { name: 'Read the terms and conditions' });
    expect(link).toHaveAttribute('href', '/terms');
    expect(terms).toHaveAccessibleDescription(/Read the terms and conditions/);
  });

  it('does not ask a student who already accepted the current version again', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockResolvedValue({ ...NEW_STUDENT, onboarding_complete: true });
    // A first registration that was rejected: the terms were accepted when it was sent.
    renderPhotos(
      makeMe({
        verification_status: 'REVOKED',
        terms: {
          current_version: '2026-12-14',
          accepted_version: '2026-12-14',
          accepted_at: '2026-12-10T10:00:00+05:30',
          must_accept: false,
        },
      }),
    );

    expect(screen.queryByRole('checkbox', { name: TERMS_TEXT })).not.toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    expect(
      screen.getByText("You've already agreed to the current terms and conditions."),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Read the terms and conditions' })).toHaveAttribute(
      'href',
      '/terms',
    );

    await user.upload(screen.getByLabelText('Front photo of your ID card'), jpeg('front.jpg'));
    await user.upload(screen.getByLabelText('Back photo of your ID card'), jpeg('back.jpg'));
    await screen.findByText('Back added');
    await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
    await user.click(screen.getByRole('button', { name: 'Send for approval' }));

    expect(await screen.findByText('Waiting page')).toBeInTheDocument();
    expect(submitOnboarding).toHaveBeenCalledWith(
      expect.objectContaining({ consent: true, terms_version: null }),
    );
  });

  it('asks again at a renewal, even for the version accepted last time', async () => {
    const user = userEvent.setup();
    vi.mocked(submitOnboarding).mockResolvedValue({ ...NEW_STUDENT, onboarding_complete: true });
    renderPhotos(
      makeMe({
        verification_status: 'EXPIRED',
        terms: {
          current_version: '2026-12-14',
          accepted_version: '2026-12-14',
          accepted_at: '2026-06-01T10:00:00+05:30',
          must_accept: true,
        },
      }),
    );

    await fillAndSend(user);

    expect(submitOnboarding).toHaveBeenCalledWith(
      expect.objectContaining({ terms_version: '2026-12-14' }),
    );
  });

  it('stays on the photos step and asks again when the terms changed meanwhile', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    const changed =
      'The terms and conditions have changed. Please read them again and tick the box.';
    vi.mocked(submitOnboarding).mockRejectedValue(new ApiError(400, 'INVALID_ONBOARDING', changed));
    const { queryClient } = renderPhotos();
    const refetch = vi.spyOn(queryClient, 'invalidateQueries');

    await fillAndSend(user);

    const terms = screen.getByRole('checkbox', { name: TERMS_TEXT });
    expect(await screen.findByText(changed)).toBeInTheDocument();
    expect(terms).not.toBeChecked();
    await waitFor(() => expect(terms).toHaveFocus());
    expect(screen.queryByText('Details step')).not.toBeInTheDocument();
    expect(screen.getByText('Front added')).toBeInTheDocument();
    expect(refetch).toHaveBeenCalledWith({ queryKey: queryKeys.me });
  });

  it('says "Sending…" on the button while the photos are on their way', async () => {
    const user = userEvent.setup();
    saveDetailsDraft({ program_id: 1, admission_year: 2024, graduation_year: 2028 });
    vi.mocked(submitOnboarding).mockReturnValue(new Promise<Me>(() => {}));
    renderPhotos();
    await fillAndSend(user);

    const button = await screen.findByRole('button', { name: 'Sending…' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });
});
