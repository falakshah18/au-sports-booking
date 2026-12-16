/**
 * The onboarding pages end to end against the mock API (MSW): the real SessionProvider, route
 * guards, `GET /programs`, `POST /me/onboarding` and `GET /me`. Only the image pipeline is stubbed
 * (canvas/HEIC work can't run in jsdom).
 */
import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequireStudent } from '@/auth/guards';
import { SessionProvider } from '@/auth/SessionProvider';
import { ToastProvider } from '@/components/ui/toast/ToastProvider';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId, type PersonaId } from '@/mocks/personas';
import TermsPage from '@/features/terms/TermsPage';
import { MOCK_TERMS } from '@/mocks/terms';
import { API_BASE, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient } from '@/test/utils';
import DetailsPage from './DetailsPage';
import type * as ImagePipeline from './imagePipeline';
import { clearOnboardingDraft } from './draft';
import PendingPage from './PendingPage';
import PhotosPage, { CONSENT_TEXT, TERMS_TEXT } from './PhotosPage';
import { PENDING_RECHECK_MS } from './queries';

/**
 * jsdom's FormData/File don't work with Node's fetch (which MSW intercepts), so the upload uses
 * Node's classes, as in mocks/handlers/student.test.ts. The picker still gets jsdom Files.
 */
const nodeBuffer = vi.hoisted(() =>
  (
    globalThis as unknown as {
      process: { getBuiltinModule(id: 'node:buffer'): { File: typeof File } };
    }
  ).process.getBuiltinModule('node:buffer'),
);
const JsdomFile = File;

vi.mock('./imagePipeline', async (importOriginal) => ({
  ...(await importOriginal<typeof ImagePipeline>()),
  prepareIdPhoto: vi.fn((file: File) =>
    Promise.resolve(
      new nodeBuffer.File([new Uint8Array(file.size)], file.name, { type: file.type }),
    ),
  ),
}));

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(async () => {
  resetDb();
  ensureMockCsrfCookie();
  sessionStorage.clear();
  clearOnboardingDraft();
  // `new FormData()` (the upload) gets Node's class; `new FormData(form)` (React, jsdom) keeps jsdom's.
  const NodeFormData = (await new Response(new URLSearchParams('a=1')).formData())
    .constructor as typeof FormData;
  const JsdomFormData = FormData;
  function UploadFormData(...args: ConstructorParameters<typeof FormData>) {
    return args.length ? new JsdomFormData(...args) : new NodeFormData();
  }
  UploadFormData.prototype = NodeFormData.prototype; // `body instanceof FormData` in apiFetch
  vi.stubGlobal('FormData', UploadFormData);
  // Node's FormData.append re-wraps anything that isn't `instanceof File` (the global one).
  vi.stubGlobal('File', nodeBuffer.File);
});

function renderApp(persona: PersonaId, path: string) {
  setPersonaId(persona);
  const router = createMemoryRouter(
    [
      {
        element: (
          <SessionProvider>
            <Outlet />
          </SessionProvider>
        ),
        children: [
          {
            element: (
              <RequireStudent allow={['needs_onboarding', 'rejected', 'expired', 'pending']} />
            ),
            children: [
              { path: '/onboarding/details', element: <DetailsPage /> },
              { path: '/onboarding/photos', element: <PhotosPage /> },
            ],
          },
          {
            element: <RequireStudent allow={['pending']} />,
            children: [{ path: '/pending', element: <PendingPage /> }],
          },
          {
            element: (
              <RequireStudent
                allow={['needs_onboarding', 'pending', 'rejected', 'expired', 'approved']}
                termsGate
              />
            ),
            children: [{ path: '/terms', element: <TermsPage /> }],
          },
          {
            element: <RequireStudent />,
            children: [{ path: '/book', element: <p>Book page</p> }],
          },
          { path: '/login', element: <p>Sign-in page</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  return router;
}

const picked = (name: string, type = 'image/jpeg') =>
  new JsdomFile([new Uint8Array(2048)], name, { type });

async function addPhotosAndSend(user: ReturnType<typeof userEvent.setup>, backType?: string) {
  await user.upload(screen.getByLabelText('Front photo of your ID card'), picked('front.jpg'));
  await user.upload(
    screen.getByLabelText('Back photo of your ID card'),
    picked('back.jpg', backType),
  );
  await screen.findByText('Back added', undefined, WAIT);
  await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
  // Only asked when GET /me says so (#150): a waiting student already agreed when they sent.
  const terms = screen.queryByRole('checkbox', { name: TERMS_TEXT });
  if (terms) await user.click(terms);
  await user.click(screen.getByRole('button', { name: 'Send for approval' }));
}

/** The rules gate (#86) comes before the steps; skip it where a test starts on the photos step. */
const acceptTerms = () => {
  const student = db.users.find((u) => u.id === 'u-student-new')!;
  student.terms_version = MOCK_TERMS.version;
  student.terms_accepted_at = new Date().toISOString();
};

/** Each step waits for the mock API; a loaded CI runner needs more than the 1 s default. */
const WAIT = { timeout: 5_000 };

// The whole journey is several renders and requests: give it room on a busy runner.
describe('onboarding against the mock API', { timeout: 30_000 }, () => {
  it('takes a new student from step 1 to the waiting page', async () => {
    const user = userEvent.setup();
    renderApp('student_new', '/onboarding/details');

    // The rules gate comes first (#86): read, agree, then Your details.
    await user.click(await screen.findByRole('checkbox', { name: /I have read and agree/ }, WAIT));
    await user.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await user.selectOptions(
      await screen.findByLabelText('Your programme', undefined, WAIT),
      'BBA',
    );
    await user.selectOptions(screen.getByLabelText('Year you joined AU'), '2024');
    await user.selectOptions(screen.getByLabelText('Graduation year'), '2028');
    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));
    expect(JSON.parse(sessionStorage.getItem('onboarding-draft')!)).toEqual({
      program_id: 4,
      admission_year: 2024,
      graduation_year: 2028,
    });

    await screen.findByRole('heading', { name: 'Photograph your AU ID card' }, WAIT);
    await addPhotosAndSend(user);

    expect(
      await screen.findByRole('heading', { name: "We're checking your ID" }, WAIT),
    ).toBeVisible();
    const student = db.users.find((u) => u.id === 'u-student-new')!;
    expect(student).toMatchObject({
      verification_status: 'PENDING',
      onboarding_complete: true,
      program_id: 4,
      admission_year: 2024,
      graduation_year: 2028,
    });
    expect(student.id_card_photos?.front.size).toBe(2048);
    // The terms tick is recorded with its version (#150).
    expect(student.terms_version).toBe(MOCK_TERMS.version);
    expect(sessionStorage.getItem('onboarding-draft')).toBeNull();
  });

  it('sends a tampered graduation year back to step 1 with the API message', async () => {
    const user = userEvent.setup();
    // Edited in devtools: before the admission year. The page trusts the draft; the API does not.
    sessionStorage.setItem(
      'onboarding-draft',
      JSON.stringify({ program_id: 1, admission_year: 2024, graduation_year: 2020 }),
    );
    acceptTerms();
    renderApp('student_new', '/onboarding/photos');
    await screen.findByRole('heading', { name: 'Photograph your AU ID card' }, WAIT);

    await addPhotosAndSend(user);

    const alert = await screen.findByRole('alert', undefined, WAIT);
    expect(alert).toHaveTextContent(
      /Pick your graduation year: from your enrolment year to \d{4}\./,
    );
    expect(await screen.findByLabelText('Graduation year', undefined, WAIT)).toHaveValue('');
    expect(db.users.find((u) => u.id === 'u-student-new')).toMatchObject({
      onboarding_complete: false,
      graduation_year: null,
    });
  });

  it('marks both tiles when the API refuses a file without naming a side', async () => {
    const user = userEvent.setup();
    sessionStorage.setItem(
      'onboarding-draft',
      JSON.stringify({ program_id: 1, admission_year: 2024, graduation_year: 2028 }),
    );
    acceptTerms();
    renderApp('student_new', '/onboarding/photos');
    await screen.findByRole('heading', { name: 'Photograph your AU ID card' }, WAIT);

    await addPhotosAndSend(user, 'image/gif');

    const tiles = await screen.findAllByText(
      'Please upload a JPEG, PNG or WebP photo under 5 MB.',
      undefined,
      WAIT,
    );
    expect(tiles).toHaveLength(2);
    // The photos stay for a retake of just the bad one; nothing was stored.
    expect(screen.getByText('Front added')).toBeInTheDocument();
    expect(screen.getByText('Back added')).toBeInTheDocument();
    expect(db.users.find((u) => u.id === 'u-student-new')!.onboarding_complete).toBe(false);
  });

  it('sends an already-approved student back to step 1 with the API message', async () => {
    const user = userEvent.setup();
    renderApp('student_pending', '/onboarding/details');
    // Staff approve while the student is changing their photos.
    await screen.findByLabelText('Your programme', undefined, WAIT);
    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));
    await screen.findByRole('heading', { name: 'Photograph your AU ID card' }, WAIT);
    db.users.find((u) => u.id === 'u-aarav')!.verification_status = 'APPROVED';

    await addPhotosAndSend(user);

    expect(await screen.findByText('Check your details', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText('Your ID is already approved.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Tell us about your course' })).toBeVisible();
  });

  it('moves from /pending to /book with the toast once staff approve (window focus)', async () => {
    renderApp('student_pending', '/pending');
    await screen.findByRole('heading', { name: "We're checking your ID" }, WAIT);
    await new Promise((resolve) => setTimeout(resolve, 100));

    db.users.find((u) => u.id === 'u-aarav')!.verification_status = 'APPROVED';
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByText('Book page', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText("You're approved — you can book now.")).toBeInTheDocument();
    act(() => focusManager.setFocused(undefined));
  });

  it('re-checks /me every 30 s on /pending without a reload', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    expect(PENDING_RECHECK_MS).toBe(30_000);
    let meRequests = 0;
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'GET' && new URL(request.url).pathname === `${API_BASE}/me`) {
        meRequests += 1;
      }
    });
    renderApp('student_pending', '/pending');
    await screen.findByRole('heading', { name: "We're checking your ID" }, WAIT);
    // Let the page's own first re-check (staleTime 0) finish before staff approve.
    await act(() => vi.advanceTimersByTimeAsync(200));
    const before = meRequests;

    db.users.find((u) => u.id === 'u-aarav')!.verification_status = 'APPROVED';
    await act(() => vi.advanceTimersByTimeAsync(PENDING_RECHECK_MS - 1_000));
    expect(screen.queryByText('Book page')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1_000));

    expect(await screen.findByText('Book page', undefined, WAIT)).toBeInTheDocument();
    expect(meRequests).toBeGreaterThan(before);
    server.events.removeAllListeners();
  });
});
