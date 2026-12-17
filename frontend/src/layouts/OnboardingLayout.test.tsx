import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { makeMe, makeSession, renderRoutes } from '@/test/utils';
import { OnboardingLayout } from './OnboardingLayout';

function renderAt(handle: object | undefined) {
  return renderRoutes(
    [
      {
        path: '/pending',
        element: <OnboardingLayout />,
        handle,
        children: [{ index: true, element: <p>Body</p> }],
      },
    ],
    { initialPath: '/pending', session: makeSession(makeMe()) },
  );
}

describe('OnboardingLayout wordmark (#107)', () => {
  it('status pages show the wordmark, not a logo image', () => {
    const { container } = renderAt(undefined);
    expect(screen.getByText('AU Sports Booking')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('step pages without a back link keep the full name for screen readers beside the title', () => {
    const { container } = renderAt({ title: 'Set up your account', step: 1, totalSteps: 3 });
    expect(container).toHaveTextContent('AU Sports Booking');
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('Set up your account')).toBeInTheDocument();
  });
});
