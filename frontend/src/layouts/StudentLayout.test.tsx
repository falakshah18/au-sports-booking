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

describe('StudentLayout wordmark link (#107)', () => {
  it('is a 44 px touch target named once ("AU Sports Booking home"), with no image', () => {
    renderLayout();
    const link = screen.getByRole('link', { name: 'AU Sports Booking home' });
    expect(link).toHaveAttribute('href', '/book');
    expect(link).toHaveClass('inline-flex', 'min-h-11', 'items-center');
    expect(within(link).getByText('AU Sports Booking')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(document.querySelector('img, svg[role="img"]')).toBeNull();
  });
});
