import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DetailRows } from './DetailList';

describe('DetailRows: narrow screens and large text', () => {
  it('lets "Change" drop under the value instead of breaking the word (320px at 130% text)', () => {
    // Raters / visual check, 23 Dec 2026: "Badminto / n" in the confirm sheet at 320 x 568, 130%.
    render(<DetailRows rows={[{ label: 'Sport', value: 'Badminton', onChange: vi.fn() }]} />);
    const dd = screen.getByRole('button', { name: 'Change sport' }).parentElement!;
    expect(dd.tagName).toBe('DD');
    expect(dd.className).toMatch(/\bflex-wrap\b/);
    // The value keeps its words whole; only a word longer than the line may break.
    const value = screen.getByText('Badminton');
    expect(value.className).toMatch(/\bbreak-words\b/);
    expect(value.className).not.toMatch(/break-all|wrap-anywhere/);
  });

  it('rows without Change keep the value on the right of its label', () => {
    render(<DetailRows rows={[{ label: 'Court', value: 'Court 1' }]} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Court 1').closest('dd')).not.toBeNull();
  });
});
