import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Skeleton } from './Skeleton';

// A fixed-width placeholder (w-40 is 10rem) grows with the root font size: at 200% text on a
// 320 px phone it is 320 px wide and pushed the loading Book page to 360 px (QA 25 Dec 2026).
describe('Skeleton at large text sizes', () => {
  it('never grows wider than its column', () => {
    const { container } = render(<Skeleton className="h-4 w-40" />);
    expect(container.firstElementChild).toHaveClass('max-w-full');
  });

  it('caps each stacked line too', () => {
    const { container } = render(<Skeleton lines={3} />);
    const rows = container.querySelectorAll('[aria-hidden="true"] > div');
    expect(rows).toHaveLength(3);
    rows.forEach((row) => expect(row).toHaveClass('max-w-full'));
  });
});
