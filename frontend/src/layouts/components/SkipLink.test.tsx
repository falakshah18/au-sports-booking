import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SkipLink } from './SkipLink';

/*
 * Raters (22 Dec 2026): Tailwind v4's `focus:not-sr-only` sets padding to 0, which cancelled the
 * link's own px-4 py-3, so the words sat jammed in the top-left corner of the 44px box.
 */
describe('SkipLink', () => {
  it('keeps its padding when it appears, with the words centred in the 44px box', () => {
    render(<SkipLink />);
    const link = screen.getByRole('link', { name: 'Skip to main content' });
    // The padding must come with the focus variant, after `not-sr-only`'s `padding: 0`.
    expect(link).toHaveClass(
      'focus:not-sr-only',
      'focus:px-4',
      'focus:py-3',
      'focus:inline-flex',
      'focus:items-center',
      'focus:min-h-11',
    );
  });

  it('moves focus into main without changing the URL', async () => {
    const user = userEvent.setup();
    render(
      <>
        <SkipLink />
        <main id="main">Page</main>
      </>,
    );
    await user.tab();
    const link = screen.getByRole('link', { name: 'Skip to main content' });
    expect(link).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('main')).toHaveFocus();
    expect(window.location.hash).toBe('');
  });
});
