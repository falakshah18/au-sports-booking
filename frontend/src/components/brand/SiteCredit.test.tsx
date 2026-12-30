import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CLEF_PAGE_URL, SiteCredit } from './SiteCredit';

function credit(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-site-credit]')!;
}

describe('SiteCredit: the line every page ends with', () => {
  it('reads "Developed by the Centre for Learning Futures", as the sign-in footer does', () => {
    render(<SiteCredit />);
    // One <p> of plain words, so a wrapped line can only break at a space.
    expect(credit().querySelectorAll('p')).toHaveLength(1);
    expect(credit().textContent).toBe('Developed by the Centre for Learning Futures');
  });

  it('is a footer, not a landmark of its own', () => {
    render(<SiteCredit />);
    // Inside <main> a footer is not a contentinfo landmark (HTML-AAM), so the page keeps the
    // landmark set its layout gives it. The layouts' tests pin that it sits inside <main>.
    expect(credit().tagName).toBe('FOOTER');
  });

  it('the phrase opens the Centre for Learning Futures page in a new tab', () => {
    render(<SiteCredit />);
    const link = screen.getByRole('link', { name: 'the Centre for Learning Futures' });
    expect(link).toHaveAttribute('href', CLEF_PAGE_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('a caller can align it (the not-found page left-aligns it with its text)', () => {
    render(<SiteCredit className="mt-6 text-left" />);
    expect(credit()).toHaveClass('mt-6', 'text-left');
  });
});
