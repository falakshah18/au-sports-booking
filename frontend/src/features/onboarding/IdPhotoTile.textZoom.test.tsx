import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IdPhotoTile } from './IdPhotoTile';

/*
 * QA 25 Dec 2026: at 200% text on a 320 px phone the caption row under a half-width tile ("Back"
 * and "Barcode side" side by side) was 349 px wide and the page scrolled sideways. The row wraps
 * now; checked in WebKit and Chromium by e2e/layout-text-zoom.spec.ts (/onboarding/photos at 393
 * and 320 px). This keeps the wrapping in every state of the tile.
 */
beforeEach(() => {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:x'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
});

const photo = new Blob(['a'], { type: 'image/jpeg' });
const STATES = [
  ['empty', { photo: undefined, processing: false }],
  ['getting ready', { photo: undefined, processing: true }],
  ['added', { photo, processing: false }],
  ['refused', { photo, processing: false, error: 'Too blurry.' }],
] as const;

describe.each(['front', 'back'] as const)('IdPhotoTile (%s): the caption row', (side) => {
  it.each(STATES)('wraps when it is %s', (_state, props) => {
    render(<IdPhotoTile side={side} onSelectFile={() => {}} {...props} />);
    const word = side === 'front' ? 'Front' : 'Back';
    const row = screen.getByText(word, { selector: 'span' }).parentElement!;
    expect(row).toHaveClass('flex', 'flex-wrap');
    // Still 44 px tall at least, so the two tiles' captions line up.
    expect(row).toHaveClass('min-h-11');
  });
});
