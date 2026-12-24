import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Filter } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { Chip } from './Chip';

describe('Chip (AU Native, 21 Dec)', () => {
  it('is a toggle button: aria-pressed follows selected, type="button" by default', () => {
    const { rerender } = render(<Chip>Badminton</Chip>);
    const chip = screen.getByRole('button', { name: 'Badminton', pressed: false });
    expect(chip).toHaveAttribute('type', 'button');
    rerender(<Chip selected>Badminton</Chip>);
    expect(screen.getByRole('button', { name: 'Badminton', pressed: true })).toBe(chip);
  });

  it('selected is the solid ink fill, not AU Red', () => {
    render(<Chip selected>All sports</Chip>);
    const chip = screen.getByRole('button');
    expect(chip).toHaveClass('bg-ink', 'border-ink', 'text-white', 'font-semibold');
    expect(chip.className).not.toMatch(/au-red/);
  });

  it('not selected is white with a hairline, ink text', () => {
    render(<Chip>Squash</Chip>);
    const chip = screen.getByRole('button');
    expect(chip).toHaveClass('bg-white', 'border-line', 'text-ink');
    expect(chip).not.toHaveClass('bg-ink');
  });

  it('has 6px corners and a 44 px touch target', () => {
    render(<Chip>Squash</Chip>);
    expect(screen.getByRole('button')).toHaveClass('rounded-au', 'min-h-11');
  });

  it('shows a count after the label, read as part of the name', () => {
    const { rerender } = render(<Chip count={7}>Waiting</Chip>);
    expect(screen.getByRole('button', { name: 'Waiting 7' })).toBeInTheDocument();
    expect(screen.getByText('7')).toHaveClass('bg-paper', 'text-slate');
    rerender(
      <Chip count={7} selected>
        Waiting
      </Chip>,
    );
    expect(screen.getByText('7')).toHaveClass('text-white');
  });

  it('shows a count of 0 (not hidden as falsy)', () => {
    render(<Chip count={0}>Rejected</Chip>);
    expect(screen.getByRole('button', { name: 'Rejected 0' })).toBeInTheDocument();
  });

  it('draws a decorative icon before the label', () => {
    render(<Chip icon={Filter}>Filters</Chip>);
    const svg = screen.getByRole('button').querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument();
  });

  it('passes clicks and other button props through, and respects disabled', async () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <Chip onClick={onClick} aria-controls="list">
        Basketball
      </Chip>,
    );
    await userEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button')).toHaveAttribute('aria-controls', 'list');
    rerender(
      <Chip onClick={onClick} disabled>
        Basketball
      </Chip>,
    );
    await userEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('has no "native" look left: a variant prop is not part of the API any more', () => {
    // @ts-expect-error -- the AU Native sport chip variant was removed (21 Dec); SportTiles replaced it.
    render(<Chip variant="native">Badminton</Chip>);
    expect(screen.getByRole('button')).toHaveClass('bg-white', 'border-line');
  });

  it('keeps hostile label text as text', () => {
    render(<Chip>{'<img src=x onerror=alert(1)>'}</Chip>);
    expect(screen.getByRole('button')).toHaveTextContent('<img src=x onerror=alert(1)>');
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('Chip in Windows high contrast (raters, 22 Dec 2026)', () => {
  it('a selected chip keeps a Highlight border when the ink fill is dropped', () => {
    render(<Chip selected>Badminton</Chip>);
    expect(screen.getByRole('button', { name: 'Badminton' }).className).toMatch(
      /forced-colors:border-\[Highlight\]/,
    );
  });
});
