/**
 * The onboarding pages end to end against the mock API (MSW): the real SessionProvider, route
 * guards, `POST /me/onboarding` and `GET /me`. The rules gate comes first (ADR-014); onboarding is one step: photos → waiting page. Only the image pipeline is stubbed
 * (canvas/HEIC work can't run in jsdom).
 */
import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequireStudent } from '@/auth/guards';
import { SessionProvider } from '@/auth/SessionProvider';
import { ToastProvider } from '@/components/ui/toast/ToastProvider';
import { db, resetDb } from '@/mocks/db';
import { server } from '@/mocks/node';
import { setPersonaId, type PersonaId } from '@/mocks/personas';
import { MOCK_TERMS } from '@/mocks/terms';
import { API_BASE, api, ensureMockCsrfCookie } from '@/mocks/utils';
import { createTestQueryClient } from '@/test/utils';
import type * as ImagePipeline from './imagePipeline';
import { clearOnboardingDraft } from './draft';
import PendingPage from './PendingPage';
import PhotosPage, { CONSENT_TEXT } from './PhotosPage';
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
            children: [{ path: '/onboarding/photos', element: <PhotosPage /> }],
          },
          {
            element: <RequireStudent allow={['pending']} />,
            children: [{ path: '/pending', element: <PendingPage /> }],
          },
          {
            element: (
              <RequireStudent
                termsGate
                allow={['needs_onboarding', 'pending', 'rejected', 'expired', 'approved']}
              />
            ),
            children: [{ path: '/terms', element: <p>Terms page</p> }],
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
  await screen.findByRole('button', { name: /Retake\s*the back photo/ }, WAIT);
  await user.click(screen.getByRole('checkbox', { name: CONSENT_TEXT }));
  await user.click(screen.getByRole('button', { name: 'Send for approval' }));
}

/** As if the student had ticked the box on /terms a moment ago (`POST /me/terms`). */
function acceptTheRules(id: string) {
  const student = db.users.find((u) => u.id === id)!;
  student.terms_accepted_at = new Date().toISOString();
  student.terms_version = MOCK_TERMS.version;
  student.privacy_accepted_at = student.terms_accepted_at;
  student.privacy_version = 'built-in';
}

/** Each step waits for the mock API; a loaded CI runner needs more than the 1 s default. */
const WAIT = { timeout: 5_000 };

// The whole journey is several renders and requests: give it room on a busy runner.
describe('onboarding against the mock API', { timeout: 30_000 }, () => {
  it('sends a new student to the rules before the photos', async () => {
    renderApp('student_new', '/onboarding/photos');
    expect(await screen.findByText('Terms page', undefined, WAIT)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Your Ahmedabad University ID card' })).toBeNull();
  });

  it('takes a student who accepted the rules from the photos straight to the waiting page', async () => {
    const user = userEvent.setup();
    acceptTheRules('u-student-new');
    renderApp('student_new', '/onboarding/photos');

    await screen.findByRole('heading', { name: 'Your Ahmedabad University ID card' }, WAIT);
    // No programme or year questions any more.
    expect(screen.queryByLabelText('Your programme')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Year you joined AU')).not.toBeInTheDocument();
    await addPhotosAndSend(user);

    expect(
      await screen.findByRole('heading', { name: "We're checking your ID" }, WAIT),
    ).toBeVisible();
    const student = db.users.find((u) => u.id === 'u-student-new')!;
    expect(student).toMatchObject({ verification_status: 'PENDING', onboarding_complete: true });
    expect(student).not.toHaveProperty('program_id');
    expect(student).not.toHaveProperty('admission_year');
    expect(student.id_card_photos?.front.size).toBe(2048);
    // The acceptance was given before the photos and is not touched by the upload (ADR-014).
    expect(student.terms_version).toBe(MOCK_TERMS.version);
    expect(sessionStorage.getItem('onboarding-draft')).toBeNull();
  });

  it('new rules published while the student picks photos: the send is refused and the student goes back to the rules gate, photos not stored', async () => {
    const user = userEvent.setup();
    acceptTheRules('u-student-new');
    const router = renderApp('student_new', '/onboarding/photos');
    await screen.findByRole('heading', { name: 'Your Ahmedabad University ID card' }, WAIT);
    // The Super admin publishes new rules after the page opened (the student's version is old now).
    db.users.find((u) => u.id === 'u-student-new')!.terms_version = '2026-12-14';

    await addPhotosAndSend(user);

    expect(await screen.findByText('Terms page', undefined, WAIT)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/terms');
    const student = db.users.find((u) => u.id === 'u-student-new')!;
    expect(student).toMatchObject({ verification_status: 'PENDING', onboarding_complete: false });
    expect(student.id_card_photos).toBeFalsy();
  });

  it('marks only the photo the API names (details.side), with its words', async () => {
    const user = userEvent.setup();
    acceptTheRules('u-student-new');
    renderApp('student_new', '/onboarding/photos');
    await screen.findByRole('heading', { name: 'Your Ahmedabad University ID card' }, WAIT);

    await addPhotosAndSend(user, 'image/gif');

    const tiles = await screen.findAllByText(
      "The back photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo.",
      undefined,
      WAIT,
    );
    // Only the photo the API names (the GIF back) is marked, not both (raters, 22 Dec 2026).
    expect(tiles).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: /Retake\s*the front photo/ }),
    ).not.toHaveAccessibleDescription();
    expect(
      screen.getByRole('button', { name: /Retake\s*the back photo/ }),
    ).toHaveAccessibleDescription(
      "The back photo isn't a photo we can read. Please send a JPEG, PNG, WebP or HEIC photo.",
    );
    // The photos stay for a retake of just the bad one; nothing was stored.
    expect(screen.getByRole('button', { name: /Retake\s*the front photo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retake\s*the back photo/ })).toBeInTheDocument();
    expect(db.users.find((u) => u.id === 'u-student-new')!.onboarding_complete).toBe(false);
  });

  it('stays on the photos page with the API message when the ID was approved meanwhile', async () => {
    const user = userEvent.setup();
    renderApp('student_pending', '/onboarding/photos');
    await screen.findByRole('heading', { name: 'Your Ahmedabad University ID card' }, WAIT);
    // Staff approve while the student is changing their photos.
    db.users.find((u) => u.id === 'u-aarav')!.verification_status = 'APPROVED';

    await addPhotosAndSend(user);

    expect(
      await screen.findByText("Your photos weren't sent", undefined, WAIT),
    ).toBeInTheDocument();
    expect(screen.getByText('Your ID is already approved.')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Your Ahmedabad University ID card' }),
    ).toBeVisible();
  });

  it("says the API's busy sentence when the upload is refused with 503, photos kept, nothing stored", async () => {
    // All 8 upload slots of the instance taken, or the photo check busy past its wait (25 Dec 2026).
    const busy = "We're checking other students' photos right now. Please try again in a minute.";
    const user = userEvent.setup();
    acceptTheRules('u-student-new');
    server.use(
      http.post(api('/me/onboarding'), () =>
        HttpResponse.json(
          { error_code: 'SERVICE_UNAVAILABLE', message: busy, request_id: 'abcdef0123456789' },
          { status: 503, headers: { 'X-Request-ID': 'abcdef0123456789' } },
        ),
      ),
    );
    renderApp('student_new', '/onboarding/photos');
    await screen.findByRole('heading', { name: 'Your Ahmedabad University ID card' }, WAIT);

    await addPhotosAndSend(user);

    expect(
      await screen.findByText("Your photos weren't sent", undefined, WAIT),
    ).toBeInTheDocument();
    expect(screen.getByText(busy)).toBeInTheDocument();
    expect(screen.queryByText(/Reference:/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retake\s*the front photo/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Retake\s*the back photo/ })).toBeInTheDocument();
    expect(db.users.find((u) => u.id === 'u-student-new')!.onboarding_complete).toBe(false);
  });

  it('moves from /pending to booking with the toast once staff approve (window focus)', async () => {
    renderApp('student_pending', '/pending');
    await screen.findByRole('heading', { name: "We're checking your ID" }, WAIT);
    await new Promise((resolve) => setTimeout(resolve, 100));

    // The rules were accepted before the photos, so an approval goes straight to booking.
    db.users.find((u) => u.id === 'u-aarav')!.verification_status = 'APPROVED';
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByText('Book page', undefined, WAIT)).toBeInTheDocument();
    expect(screen.getByText("You're approved — you can book now.")).toBeInTheDocument();
    act(() => focusManager.setFocused(undefined));
  });

  it('sends an approved student to the terms when new rules were published meanwhile', async () => {
    renderApp('student_pending', '/pending');
    await screen.findByRole('heading', { name: "We're checking your ID" }, WAIT);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const aarav = db.users.find((u) => u.id === 'u-aarav')!;
    aarav.verification_status = 'APPROVED';
    aarav.terms_version = '2026-12-14';
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByText('Terms page', undefined, WAIT)).toBeInTheDocument();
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
