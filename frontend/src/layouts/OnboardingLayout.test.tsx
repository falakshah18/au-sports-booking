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

/*
 * F-06 (25 Dec 2026): at 200% text the bar grew wider than a 393px phone and its contents stuck out
 * of its fixed 56px height. jsdom has no layout: e2e/layout-text-zoom.spec.ts checks the real
 * sizes; these pin the rules that make it fit.
 */
describe('OnboardingLayout: large text (F-06) and toasts (F-10)', () => {
  // The row inside each bar (the step pages' progress bar is the header's second child).
  const bars = () => Array.from(document.querySelectorAll<HTMLElement>('header > div:first-child'));

  it.each([
    ['status pages', undefined],
    ['step pages', { title: 'Set up your account', step: 1, totalSteps: 3 }],
    ['step pages with a back link', { title: 'Your ID card', backTo: '/onboarding/photos' }],
  ])('%s: the bar is at least 56px tall, never a fixed height', (_, handle) => {
    renderAt(handle);
    expect(bars().length).toBeGreaterThan(0);
    for (const bar of bars()) {
      expect(bar.className).toMatch(/(^|\s)min-h-appbar(\s|$)/);
      expect(bar.className).not.toMatch(/(^|\s)h-appbar(\s|$)/);
    }
  });

  it('the logo is drawn at its own size and may shrink beside large text', () => {
    renderAt(undefined);
    const logo = screen.getByRole('img', { name: 'Ahmedabad University' });
    // Marked important (`!`): Wordmark's own h-10 and shrink-0 stay in the class list (cn does not
    // merge classes), so these must win whatever order the CSS has.
    expect(logo.className).toMatch(/(^|\s)h-\[40px\]!(\s|$)/);
    expect(logo.className).toMatch(/(^|\s)shrink!(\s|$)/);
    expect(logo.className).toMatch(/(^|\s)min-w-0(\s|$)/);
    expect(logo.className).toMatch(/(^|\s)object-contain(\s|$)/);
  });

  it('a long title wraps instead of being cut, and the step count can move to a second row', () => {
    renderAt({ title: 'Send your Ahmedabad University ID card photos', step: 2, totalSteps: 3 });
    const title = screen.getByText('Send your Ahmedabad University ID card photos');
    expect(title.className).not.toMatch(/(^|\s)truncate(\s|$)/);
    expect(bars()[0].className).toMatch(/(^|\s)flex-wrap(\s|$)/);
  });

  it('the page ends in room for a toast while one shows, and long words break', () => {
    renderAt(undefined);
    const main = screen.getByRole('main');
    expect(main.className).toContain('pb-[max(2.5rem,var(--toast-space,0px))]');
    expect(main.className).toMatch(/(^|\s)break-words(\s|$)/);
  });
});

describe('OnboardingLayout: the credit line every page ends with', () => {
  it.each([
    ['status pages', undefined],
    ['step pages', { title: 'Set up your account', step: 1, totalSteps: 3 }],
    ['step pages with a back link', { title: 'Your ID card', backTo: '/onboarding/photos' }],
  ])('%s end in the credit line, inside main', (_, handle) => {
    renderAt(handle);
    const main = screen.getByRole('main');
    const credit = document.querySelector<HTMLElement>('[data-site-credit]')!;
    expect(credit.textContent).toBe('Developed by the Centre for Learning Futures');
    expect(credit.closest('main')).toBe(main);
    expect(main.lastElementChild).toBe(credit);
    // The step grows to fill the window, so a short page's credit sits at the bottom (30 Dec 2026).
    expect(main.className).toContain('flex-col');
    expect(credit.previousElementSibling!.className).toContain('flex-1');
  });
});
