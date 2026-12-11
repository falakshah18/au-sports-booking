import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { Me, Program } from '@/lib/api/types';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import DetailsPage from './DetailsPage';
import { loadDetailsDraft } from './draft';

const PROGRAMS: Program[] = [
  { id: 1, name: 'BTech', duration_years: 4 },
  { id: 4, name: 'BBA', duration_years: 4 },
];

const NEW_STUDENT = makeMe({
  id: 'u-new',
  full_name: 'Tanvi Kapoor',
  email: 'tanvi.kapoor@ahduni.edu.in',
  verification_status: 'PENDING',
  onboarding_complete: false,
  program: null,
  admission_year: null,
  verified_until: null,
});

function renderDetails(me: Me) {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.programs, PROGRAMS);
  return renderRoutes(
    [
      { path: '/onboarding/details', element: <DetailsPage /> },
      { path: '/onboarding/photos', element: <p>Photos step</p> },
    ],
    { initialPath: '/onboarding/details', session: makeSession(me), queryClient },
  );
}

beforeEach(() => sessionStorage.clear());

describe('DetailsPage (S02)', () => {
  it('shows the Google name and email read-only', () => {
    renderDetails(NEW_STUDENT);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Tell us about your course' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Tanvi Kapoor')).toBeInTheDocument();
    expect(screen.getByText('tanvi.kapoor@ahduni.edu.in')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('explains what is missing instead of moving on', async () => {
    const user = userEvent.setup();
    renderDetails(NEW_STUDENT);

    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));

    expect(screen.getByText('Choose your programme')).toBeInTheDocument();
    expect(screen.getByText('Choose the year you joined AU')).toBeInTheDocument();
    const programme = screen.getByLabelText('Your programme');
    expect(programme).toHaveAttribute('aria-invalid', 'true');
    expect(programme).toHaveFocus();
    expect(screen.queryByText('Photos step')).not.toBeInTheDocument();

    // Fixing one field clears its error; the other stays.
    await user.selectOptions(programme, 'BBA');
    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));
    expect(screen.queryByText('Choose your programme')).not.toBeInTheDocument();
    expect(screen.getByText('Choose the year you joined AU')).toBeInTheDocument();
    expect(screen.getByLabelText('Year you joined AU')).toHaveFocus();
  });

  it('keeps the choices for the photos step and moves on', async () => {
    const user = userEvent.setup();
    renderDetails(NEW_STUDENT);

    await user.selectOptions(screen.getByLabelText('Your programme'), 'BTech');
    await user.selectOptions(screen.getByLabelText('Year you joined AU'), '2024');
    await user.click(screen.getByRole('button', { name: 'Next: ID card photos' }));

    expect(await screen.findByText('Photos step')).toBeInTheDocument();
    expect(loadDetailsDraft('u-new')).toEqual({ program_id: 1, admission_year: 2024 });
  });

  it('pre-fills what the server knows when re-checking an ID', () => {
    renderDetails(
      makeMe({
        verification_status: 'EXPIRED',
        program: { id: 4, name: 'BBA', duration_years: 4 },
        admission_year: 2022,
      }),
    );
    expect(screen.getByLabelText('Your programme')).toHaveValue('4');
    expect(screen.getByLabelText('Year you joined AU')).toHaveValue('2022');
  });
});
