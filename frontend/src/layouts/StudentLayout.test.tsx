import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { makeMe, makeSession, renderRoutes } from '@/test/utils';
import { StudentLayout } from './StudentLayout';

function renderLayout() {
  renderRoutes(
    [
      {
        path: '/book',
        element: <StudentLayout />,
        children: [{ index: true, element: <p>Book page</p> }],
      },
    ],
    { initialPath: '/book', session: makeSession(makeMe({ full_name: 'Aarav Shah' })) },
  );
}

describe('StudentLayout logo link (#92 finding 4)', () => {
  it('is a 44 px touch target, with the text wordmark centred in it', () => {
    renderLayout();
    const link = screen.getByRole('link', { name: 'AU Sports Booking' });
    expect(link).toHaveAttribute('href', '/book');
    expect(link).toHaveClass('inline-flex', 'min-h-11', 'items-center');
    expect(within(link).getByText('AU Sports Booking')).toHaveClass('font-bold');
    expect(within(link).queryByRole('img')).not.toBeInTheDocument();
  });
});
