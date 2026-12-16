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
  it('is a 44 px touch target, with the 125x41 logo unchanged and centred in it', () => {
    renderLayout();
    const link = screen.getByRole('link', { name: 'Ahmedabad University' });
    expect(link).toHaveAttribute('href', '/book');
    expect(link).toHaveClass('inline-flex', 'min-h-11', 'items-center');
    expect(within(link).getByRole('img')).toHaveStyle({ width: '125px', height: '41px' });
  });
});
