import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Wordmark, WORDMARK_TEXT } from './Wordmark';

/*
 * The bars show Ahmedabad University's official logo (owner, 22 Dec 2026). The University is never
 * shortened to "AU" anywhere a student or staff member can read it.
 */
describe('Wordmark: the official Ahmedabad University logo', () => {
  it('is one image named "Ahmedabad University", never "AU"', () => {
    const { container } = render(<Wordmark />);
    const logo = screen.getByRole('img', { name: 'Ahmedabad University' });
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(logo).toHaveAttribute('alt', 'Ahmedabad University');
    expect(container.textContent).toBe('');
    expect(container.innerHTML).not.toMatch(/\bAU\b/);
  });

  it('names the app in full for links and titles', () => {
    expect(WORDMARK_TEXT).toBe('Ahmedabad University Sports Booking');
  });

  it('defaults to the white "reverse" logo for the AU Red bars', () => {
    render(<Wordmark />);
    const src = screen.getByRole('img').getAttribute('src') ?? '';
    expect(src).toMatch(/au-logo-reverse\.webp/);
  });

  it('look="display" is the full-colour logo, for light bars', () => {
    render(<Wordmark look="display" />);
    const src = screen.getByRole('img').getAttribute('src') ?? '';
    expect(src).toMatch(/au-logo\.webp/);
    expect(src).not.toMatch(/reverse/);
  });

  it('compact shows the mark alone (white on red, colour on light), still named in full', () => {
    const { unmount } = render(<Wordmark compact />);
    let logo = screen.getByRole('img', { name: 'Ahmedabad University' });
    expect(logo.getAttribute('src')).toMatch(/au-mark-reverse\.webp/);
    expect(logo).toHaveClass('h-8', 'w-8');
    unmount();
    render(<Wordmark compact look="display" />);
    logo = screen.getByRole('img', { name: 'Ahmedabad University' });
    expect(logo.getAttribute('src')).toMatch(/au-mark\.webp/);
    expect(logo.getAttribute('src')).not.toMatch(/reverse/);
  });

  it('reserves its space while loading: the files own size, drawn size from CSS', () => {
    const { unmount } = render(<Wordmark />);
    let logo = screen.getByRole('img');
    expect(logo).toHaveAttribute('width', '450');
    expect(logo).toHaveAttribute('height', '162');
    expect(logo).toHaveClass('h-10', 'w-auto', 'shrink-0');
    unmount();
    render(<Wordmark compact />);
    logo = screen.getByRole('img');
    expect(logo).toHaveAttribute('width', '161');
    expect(logo).toHaveAttribute('height', '162');
  });

  it('cannot be dragged off the bar, and takes extra classes', () => {
    render(<Wordmark className="h-12" />);
    const logo = screen.getByRole('img');
    expect(logo).toHaveAttribute('draggable', 'false');
    expect(logo).toHaveClass('select-none', 'h-12');
  });
});
