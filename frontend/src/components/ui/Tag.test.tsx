import { render, screen } from '@testing-library/react';
import { Ban } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { Tag, type TagTone } from './Tag';

describe('Tag (AU Native, 21 Dec)', () => {
  it('is a small worded label with 6px corners, semibold, no tracked capitals', () => {
    render(<Tag>Waiting</Tag>);
    const tag = screen.getByText('Waiting');
    expect(tag.tagName).toBe('SPAN');
    expect(tag).toHaveClass('rounded-au', 'font-semibold', 'whitespace-nowrap');
    expect(tag.className).not.toMatch(/uppercase|tracking-|font-bold|rounded-full/);
  });

  it('defaults to the neutral tone and the medium size', () => {
    render(<Tag>Admin</Tag>);
    expect(screen.getByText('Admin')).toHaveClass('bg-offwhite', 'text-charcoal', 'text-sm');
  });

  it.each<[TagTone, string[]]>([
    ['neutral', ['bg-offwhite', 'text-charcoal']],
    ['red', ['bg-au-red-tint', 'text-au-red']],
    ['green', ['bg-green-tint', 'text-green']],
    ['amber', ['bg-amber-tint', 'text-amber']],
    ['blue', ['bg-blue-tint', 'text-blue']],
    ['gold', ['bg-gold-tint', 'text-gold-dark']],
    ['danger', ['bg-danger-tint', 'text-danger']],
    ['solidRed', ['bg-au-red', 'text-white']],
  ])('tone %s', (tone, classes) => {
    render(<Tag tone={tone}>Label</Tag>);
    expect(screen.getByText('Label')).toHaveClass(...classes);
  });

  it('small size is smaller text and a smaller icon', () => {
    render(
      <Tag size="sm" icon={Ban}>
        Closed
      </Tag>,
    );
    const tag = screen.getByText('Closed');
    expect(tag).toHaveClass('text-xs');
    expect(tag.querySelector('svg')).toHaveAttribute('width', '13');
  });

  it('an icon is decorative: the words carry the meaning', () => {
    render(<Tag icon={Ban}>Closed</Tag>);
    const svg = screen.getByText('Closed').querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('width', '15');
  });

  it('can wrap a long status in a narrow table cell (opt-in, tags stay nowrap by default)', () => {
    render(<Tag wrap>Booked by staff member</Tag>);
    const tag = screen.getByText('Booked by staff member');
    expect(tag).toHaveClass('max-w-full', 'wrap-anywhere', 'whitespace-normal');
    expect(tag).not.toHaveClass('whitespace-nowrap');
  });

  it('takes extra classes', () => {
    render(<Tag className="ml-2">Staff</Tag>);
    expect(screen.getByText('Staff')).toHaveClass('ml-2');
  });
});
