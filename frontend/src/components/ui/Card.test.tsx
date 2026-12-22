import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Card } from './Card';

describe('Card (AU Native, 21 Dec)', () => {
  it('is a white surface with a hairline border and 6px corners, no shadow', () => {
    render(<Card>Body</Card>);
    const card = screen.getByText('Body');
    expect(card.tagName).toBe('DIV');
    expect(card).toHaveClass('rounded-au', 'border', 'border-line', 'bg-white');
    expect(card.className).not.toMatch(/shadow|rounded-(xl|2xl|lg)/);
  });

  it.each([
    ['none', []],
    ['sm', ['p-3']],
    ['md', ['p-4', 'md:p-5']],
    ['lg', ['p-5', 'md:p-6']],
  ] as const)('padding %s', (padding, classes) => {
    render(<Card padding={padding}>Body</Card>);
    const card = screen.getByText('Body');
    if (classes.length) expect(card).toHaveClass(...classes);
    else expect(card.className).not.toMatch(/\bp-\d/);
  });

  it('renders as the element asked for, with its props (a labelled section)', () => {
    render(
      <>
        <h2 id="t">Right now</h2>
        <Card as="section" aria-labelledby="t">
          Body
        </Card>
      </>,
    );
    expect(screen.getByRole('region', { name: 'Right now' })).toHaveTextContent('Body');
  });

  it('as="li" is a list item', () => {
    render(
      <ul>
        <Card as="li">One</Card>
      </ul>,
    );
    expect(screen.getByRole('listitem')).toHaveTextContent('One');
  });

  it('interactive cards show a hover state; plain ones do not', () => {
    const { rerender } = render(<Card>Body</Card>);
    expect(screen.getByText('Body').className).not.toMatch(/hover:/);
    rerender(<Card interactive>Body</Card>);
    expect(screen.getByText('Body')).toHaveClass('hover:bg-paper');
  });
});
