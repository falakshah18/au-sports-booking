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

describe('OnboardingLayout: the official logo, never "AU"', () => {
  it('status pages show the white Ahmedabad University logo on the red bar', () => {
    const { container } = renderAt(undefined);
    const logo = screen.getByRole('img', { name: 'Ahmedabad University' });
    expect(logo.getAttribute('src')).toMatch(/au-logo-reverse\.webp/);
    expect(container.textContent).not.toMatch(/\bAU\b/);
  });

  it('step pages without a back link show the mark alone beside the title', () => {
    const { container } = renderAt({ title: 'Set up your account', step: 1, totalSteps: 3 });
    const mark = screen.getByRole('img', { name: 'Ahmedabad University' });
    expect(mark.getAttribute('src')).toMatch(/au-mark-reverse\.webp/);
    expect(screen.getByText('Set up your account')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\bAU\b/);
  });

  it('step pages with a back link show Back instead of the logo', () => {
    renderAt({ title: 'Your ID card', step: 2, totalSteps: 3, backTo: '/onboarding/profile' });
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute(
      'href',
      '/onboarding/profile',
    );
    expect(screen.queryByRole('img', { name: 'Ahmedabad University' })).not.toBeInTheDocument();
  });
});
