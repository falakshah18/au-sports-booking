import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Wordmark, WORDMARK_TEXT } from './Wordmark';

describe('Wordmark (#107)', () => {
  it('renders the text "AU Sports Booking" and no image', () => {
    const { container } = render(<Wordmark />);
    expect(screen.getByText('AU Sports Booking')).toBeInTheDocument();
    expect(WORDMARK_TEXT).toBe('AU Sports Booking');
    expect(container.querySelector('img, svg, picture, canvas')).toBeNull();
  });

  it('compact draws "AU" but keeps the full name for screen readers, once', () => {
    const { container } = render(<Wordmark compact />);
    expect(container).toHaveTextContent('AU Sports Booking');
    expect(container.textContent).toBe('AU Sports Booking');
    expect(screen.getByText('Sports Booking')).toHaveClass('sr-only');
  });

  it('survives 320 px: wraps instead of overflowing, shrinks inside a flex row', () => {
    const { container } = render(<Wordmark />);
    expect(container.firstElementChild).toHaveClass('min-w-0', 'break-words');
  });

  it('takes its colour from the bar (white on AU red, system colours in forced-colours mode)', () => {
    const { container } = render(<Wordmark />);
    const classes = container.firstElementChild?.className ?? '';
    expect(classes).not.toMatch(/text-white|text-au|bg-|\[#/);
  });
});
