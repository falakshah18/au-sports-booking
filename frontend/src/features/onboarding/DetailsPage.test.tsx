import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me, Program } from '@/lib/api/types';
import { server } from '@/mocks/node';
import { api } from '@/mocks/utils';
import { createMemoryRouter, RouterProvider } from 'react-router';
import {
  createTestQueryClient,
  makeMe,
  makeSession,
  renderRoutes,
  renderWithProviders,
} from '@/test/utils';
import DetailsPage from './DetailsPage';
import { loadDetailsDraft } from './draft';

const PROGRAMS: Program[] = [
  { id: 1, name: 'BTech' },
  { id: 4, name: 'BBA' },
];

const NEW_STUDENT = makeMe({
  id: 'u-new',
  full_name: 'Tanvi Kapoor',
  email: 'tanvi.kapoor@ahduni.edu.in',
  verification_status: 'PENDING',
  onboarding_complete: false,
  program: null,
  admission_year: null,
  graduation_year: null,
  verified_until: null,
});

function renderDetails(me: Me, programs: Program[] | null = PROGRAMS) {
  const queryClient = createTestQueryClient();
  if (programs) queryClient.setQueryData(queryKeys.programs, programs);
  return renderRoutes(
    [
      { path: '/onboarding/details', element: <DetailsPage /> },
      { path: '/onboarding/photos', element: <p>Photos step</p> },
    ],
    { initialPath: '/onboarding/details', session: makeSession(me), queryClient },
  );
}

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.useRealTimers();
});
afterAll(() => server.close());
beforeEach(() => sessionStorage.clear());

const yearOptions = () =>
  within(screen.getByLabelText('Year you joined AU'))
    .getAllByRole('option')
    .map((option) => option.getAttribute('value'))
    .filter(Boolean)
    .map(Number);

const graduationOptions = () =>
  within(screen.getByLabelText('Graduation year'))
    .getAllByRole('option')
    .map((option) => option.getAttribute('value'))
    .filter(Boolean)
    .map(Number);

describe('DetailsPage (S02)', () => {
  it('shows the Google name and email read-only', () => {
    renderDetails(NEW_STUDENT);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Tell us about your course' }),
    ).toBeInTheDocument();
    // ADR-012: the programme no longer decides how long access lasts.
    expect(
      screen.getByText('Sports office staff check this against your ID card.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/how long your access lasts/)).not.toBeInTheDocument();
    expect(screen.getByText('Tanvi Kapoor')).toBeInTheDocument();
    expect(screen.getByText('tanvi.kapoor@ahduni.edu.in')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('explains what is missing instead of moving on', async () => {
    const user = userEvent.setup();
    renderDetails(NEW_STUDENT);

    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));

    // The summary takes focus and lists every problem as a link to its field.
    const summary = screen.getByRole('alert', { name: 'There is a problem' });
    expect(summary).toHaveFocus();
    expect(
      within(summary)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual([
      'Choose your programme',
      'Choose the year you joined AU',
      'Choose the year you expect to graduate',
    ]);
    const programme = screen.getByLabelText('Your programme');
    expect(programme).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('Choose the year you joined AU')).toHaveLength(2);
    await user.click(within(summary).getByRole('link', { name: 'Choose the year you joined AU' }));
    expect(screen.getByLabelText('Year you joined AU')).toHaveFocus();
    expect(screen.queryByText('Photos step')).not.toBeInTheDocument();

    // Fixing one field clears its error; the other stays.
    await user.selectOptions(programme, 'BBA');
    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));
    expect(screen.queryByText('Choose your programme')).not.toBeInTheDocument();
    expect(screen.getAllByText('Choose the year you joined AU')).toHaveLength(2);
    expect(screen.getByRole('alert', { name: 'There is a problem' })).toHaveFocus();
  });

  it('shows no summary until a submit fails, and drops it once everything is fixed', async () => {
    const user = userEvent.setup();
    renderDetails(NEW_STUDENT);
    expect(screen.queryByRole('alert', { name: 'There is a problem' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));
    await user.selectOptions(screen.getByLabelText('Your programme'), 'BBA');
    await user.selectOptions(screen.getByLabelText('Year you joined AU'), '2024');
    await user.selectOptions(screen.getByLabelText('Graduation year'), '2028');
    expect(screen.queryByRole('alert', { name: 'There is a problem' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));
    expect(await screen.findByText('Photos step')).toBeInTheDocument();
  });

  it('refocuses the summary on every failed submit, even with the same errors', async () => {
    const user = userEvent.setup();
    renderDetails(NEW_STUDENT);
    const next = screen.getByRole('button', { name: 'Next: ID card photos' });
    await user.click(next);
    await user.click(screen.getByLabelText('Your programme'));
    expect(screen.getByRole('alert', { name: 'There is a problem' })).not.toHaveFocus();
    await user.click(next);
    expect(screen.getByRole('alert', { name: 'There is a problem' })).toHaveFocus();
  });

  it('keeps the choices for the photos step and moves on', async () => {
    const user = userEvent.setup();
    renderDetails(NEW_STUDENT);

    await user.selectOptions(screen.getByLabelText('Your programme'), 'BTech');
    await user.selectOptions(screen.getByLabelText('Year you joined AU'), '2024');
    await user.selectOptions(screen.getByLabelText('Graduation year'), '2028');
    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));

    expect(await screen.findByText('Photos step')).toBeInTheDocument();
    expect(loadDetailsDraft()).toEqual({
      program_id: 1,
      admission_year: 2024,
      graduation_year: 2028,
    });
  });

  it('pre-fills what the server knows when re-checking an ID', () => {
    renderDetails(
      makeMe({
        verification_status: 'EXPIRED',
        program: { id: 4, name: 'BBA' },
        admission_year: 2022,
        graduation_year: 2026,
      }),
    );
    expect(screen.getByLabelText('Your programme')).toHaveValue('4');
    expect(screen.getByLabelText('Year you joined AU')).toHaveValue('2022');
    expect(screen.getByLabelText('Graduation year')).toHaveValue('2026');
  });

  it('asks a student who onboarded before 13 Dec 2026 for the graduation year', async () => {
    const user = userEvent.setup();
    renderDetails(
      makeMe({
        verification_status: 'EXPIRED',
        program: { id: 4, name: 'BBA' },
        admission_year: 2022,
        graduation_year: null,
      }),
    );
    expect(screen.getByLabelText('Graduation year')).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));

    expect(screen.getAllByText('Choose the year you expect to graduate')).toHaveLength(2);
    expect(screen.getByRole('alert', { name: 'There is a problem' })).toHaveFocus();
    expect(screen.queryByText('Photos step')).not.toBeInTheDocument();
  });

  it('says the graduation year is required and never changes access', () => {
    renderDetails(NEW_STUDENT);
    const graduation = screen.getByLabelText('Graduation year');
    expect(graduation).toBeRequired();
    expect(graduation).toHaveAccessibleDescription(
      "The year you expect to finish your course. Only for our records: it doesn't change your access.",
    );
    // No phone number is collected (13 Dec 2026 decision).
    expect(screen.queryByLabelText(/phone/i)).not.toBeInTheDocument();
  });

  it('offers graduation years from the enrolment year to ten years ahead, by the IST year', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T12:00:00+05:30'));
    const user = userEvent.setup();
    renderDetails(NEW_STUDENT);
    // Nothing chosen yet: from the oldest enrolment year the API accepts.
    expect(graduationOptions()[0]).toBe(1976);
    expect(graduationOptions().at(-1)).toBe(2036);

    await user.selectOptions(screen.getByLabelText('Year you joined AU'), '2024');
    expect(graduationOptions()).toEqual([
      2024, 2025, 2026, 2027, 2028, 2029, 2030, 2031, 2032, 2033, 2034, 2035, 2036,
    ]);
  });

  it('drops a graduation year that is before a newly chosen enrolment year', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T12:00:00+05:30'));
    const user = userEvent.setup();
    renderDetails(NEW_STUDENT);
    await user.selectOptions(screen.getByLabelText('Your programme'), 'BTech');
    await user.selectOptions(screen.getByLabelText('Year you joined AU'), '2020');
    await user.selectOptions(screen.getByLabelText('Graduation year'), '2022');

    await user.selectOptions(screen.getByLabelText('Year you joined AU'), '2024');

    expect(screen.getByLabelText('Graduation year')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));
    expect(screen.getAllByText('Choose the year you expect to graduate')).toHaveLength(2);
    expect(loadDetailsDraft()).toBeNull();
  });

  it('treats a saved graduation year the API would refuse as not chosen', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T12:00:00+05:30'));
    for (const graduation of [2021, 2037]) {
      const view = renderDetails(
        makeMe({
          verification_status: 'REVOKED',
          program: PROGRAMS[0],
          admission_year: 2022,
          graduation_year: graduation,
        }),
      );
      expect(screen.getByLabelText('Year you joined AU')).toHaveValue('2022');
      expect(screen.getByLabelText('Graduation year')).toHaveValue('');
      view.unmount();
    }
  });

  it('offers exactly the years the API accepts, by the IST year', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 11:59:59 PM IST on 31 Dec: still 2026.
    vi.setSystemTime(new Date('2026-12-31T18:29:59Z'));
    const first = renderDetails(NEW_STUDENT);
    expect(yearOptions()).toHaveLength(51);
    expect(yearOptions()[0]).toBe(2026);
    expect(yearOptions().at(-1)).toBe(1976);
    first.unmount();

    // Midnight IST: already 2027 in India while it is still 2026 in UTC.
    vi.setSystemTime(new Date('2026-12-31T18:30:00Z'));
    renderDetails(NEW_STUDENT);
    expect(yearOptions()[0]).toBe(2027);
    expect(yearOptions().at(-1)).toBe(1977);
    expect(yearOptions()).toHaveLength(51);
  });

  it('treats a saved year the API would refuse as not chosen', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T12:00:00+05:30'));
    renderDetails(
      makeMe({ verification_status: 'EXPIRED', admission_year: 1970, program: PROGRAMS[0] }),
    );
    expect(screen.getByLabelText('Year you joined AU')).toHaveValue('');
    expect(screen.getByLabelText('Your programme')).toHaveValue('1');
  });

  it('says when no programmes are set up yet and does not move on', async () => {
    const user = userEvent.setup();
    renderDetails(NEW_STUDENT, []);
    expect(
      screen.getByText(
        "Programmes haven't been set up yet. Please try again later or visit the sports office.",
      ),
    ).toBeInTheDocument();
    const next = screen.getByRole('button', { name: 'Next: ID card photos' });
    expect(next).toBeDisabled();
    await user.click(next);
    expect(screen.queryByText('Photos step')).not.toBeInTheDocument();
  });

  it('offers Try again when the programmes fail to load', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(
        api('/programs'),
        () =>
          HttpResponse.json(
            { error_code: 'SERVER_ERROR', message: 'Internal error' },
            { status: 500 },
          ),
        { once: true },
      ),
    );
    renderDetails(NEW_STUDENT, null);
    expect(await screen.findByText("We couldn't load the list of programmes.")).toBeVisible();
    expect(screen.getByRole('button', { name: 'Next: ID card photos' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    // The mock API's real list this time.
    expect(await screen.findByLabelText('Your programme')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'BBA' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next: ID card photos' })).toBeEnabled();
  });

  it("does not offer a programme that is no longer active, even if it was the student's", () => {
    renderDetails(
      makeMe({
        verification_status: 'REVOKED',
        program: { id: 9, name: 'Closed programme' },
        admission_year: 2024,
      }),
    );
    expect(screen.getByLabelText('Your programme')).toHaveValue('');
    expect(screen.queryByRole('option', { name: 'Closed programme' })).not.toBeInTheDocument();
  });

  it('ignores a draft in storage that is not three whole numbers', () => {
    for (const raw of [
      '{',
      '{"program_id":"1","admission_year":2024,"graduation_year":2028}',
      '{"program_id":1,"admission_year":2024}',
      '{"program_id":1,"admission_year":2024,"graduation_year":"2028"}',
      'null',
      '[]',
    ]) {
      sessionStorage.setItem('onboarding-draft', raw);
      const view = renderDetails(NEW_STUDENT);
      expect(screen.getByLabelText('Your programme')).toHaveValue('');
      view.unmount();
    }
  });

  it("shows the API's message from step 2 once, as one alert", () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.programs, PROGRAMS);
    const router = createMemoryRouter([{ path: '/onboarding/details', element: <DetailsPage /> }], {
      initialEntries: [
        { pathname: '/onboarding/details', state: { notice: 'Choose the year you joined AU.' } },
      ],
    });
    renderWithProviders(<RouterProvider router={router} />, {
      session: makeSession(NEW_STUDENT),
      queryClient,
    });

    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('Check your details');
    expect(alerts[0]).toHaveTextContent('Choose the year you joined AU.');
  });

  it('shows no notice for anything but a message string in the history state', () => {
    for (const notice of [undefined, '', 42, { html: '<b>x</b>' }]) {
      const router = createMemoryRouter(
        [{ path: '/onboarding/details', element: <DetailsPage /> }],
        { initialEntries: [{ pathname: '/onboarding/details', state: { notice } }] },
      );
      const queryClient = createTestQueryClient();
      queryClient.setQueryData(queryKeys.programs, PROGRAMS);
      const view = renderWithProviders(<RouterProvider router={router} />, {
        session: makeSession(NEW_STUDENT),
        queryClient,
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      view.unmount();
    }
  });
});
