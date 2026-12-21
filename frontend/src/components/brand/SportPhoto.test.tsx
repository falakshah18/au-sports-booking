import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { SportPhoto } from './SportPhoto';
import type * as SportMetaModule from './sportMeta';
import { sportMeta } from './sportMeta';

// "Unzoomed": the badminton photo framed with zoom 1, to check that no transform is added then.
vi.mock('./sportMeta', async (importOriginal) => {
  const actual = await importOriginal<typeof SportMetaModule>();
  return {
    ...actual,
    sportMeta: (name: string) =>
      name === 'Unzoomed'
        ? { ...actual.sportMeta('Badminton'), focus: '20% 30%', zoom: 1 }
        : actual.sportMeta(name),
  };
});

/** The <img> SportPhoto drew, or null. */
function photoOf(ui: ReactElement): HTMLImageElement | null {
  return render(ui).container.querySelector('img');
}

describe('SportPhoto', () => {
  it('renders nothing for a sport the office added later (no photo)', () => {
    const { container } = render(<SportPhoto sportName="Kabaddi" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('is decorative: alt="" (the sport is always written next to it)', () => {
    const img = photoOf(<SportPhoto sportName="Badminton" />)!;
    expect(img).toHaveAttribute('alt', '');
  });

  it('serves the 952 px WebP with a 480w / 952w srcset', () => {
    const meta = sportMeta('Badminton');
    const img = photoOf(<SportPhoto sportName="Badminton" />)!;
    expect(img).toHaveAttribute('src', meta.photo);
    expect(img.getAttribute('src')).toMatch(/\.webp$/);
    expect(img).toHaveAttribute('srcset', meta.photoSrcSet);
    const widths = img
      .getAttribute('srcset')!
      .split(', ')
      .map((candidate) => candidate.split(' ')[1]);
    expect(widths).toEqual(['480w', '952w']);
  });

  it('defaults sizes to a banner (560px on desktop, full width on phones), and takes its own', () => {
    expect(photoOf(<SportPhoto sportName="Squash" />)).toHaveAttribute(
      'sizes',
      '(min-width: 1024px) 560px, 100vw',
    );
    expect(photoOf(<SportPhoto sportName="Squash" sizes="104px" />)).toHaveAttribute(
      'sizes',
      '104px',
    );
  });

  it('is lazy by default, eager when asked, and always decodes off the main thread', () => {
    const lazy = photoOf(<SportPhoto sportName="Futsal" />)!;
    expect(lazy).toHaveAttribute('loading', 'lazy');
    expect(lazy).toHaveAttribute('decoding', 'async');
    const eager = photoOf(<SportPhoto sportName="Futsal" loading="eager" />)!;
    expect(eager).toHaveAttribute('loading', 'eager');
    expect(eager).toHaveAttribute('decoding', 'async');
  });

  it('keeps the play in frame with object-position = the photo focus, and no zoom on banners', () => {
    const { focus } = sportMeta('Table tennis');
    const img = photoOf(<SportPhoto sportName="Table tennis" />)!;
    expect(img.style.objectPosition).toBe(focus);
    expect(img.style.transform).toBe('');
    expect(img.style.transformOrigin).toBe('');
  });

  it('zooms in on the focus for tiles and thumbnails (`zoomed`)', () => {
    const { focus, zoom } = sportMeta('Table tennis');
    expect(zoom).not.toBe(1);
    const img = photoOf(<SportPhoto sportName="Table tennis" zoomed />)!;
    expect(img.style.transform).toBe(`scale(${zoom})`);
    expect(img.style.transformOrigin).toBe(focus);
    expect(img.style.objectPosition).toBe(focus);
  });

  it('adds no transform when the photo is framed with zoom 1, even when `zoomed`', () => {
    const img = photoOf(<SportPhoto sportName="Unzoomed" zoomed />)!;
    expect(img.style.objectPosition).toBe('20% 30%');
    expect(img.style.transform).toBe('');
    expect(img.style.transformOrigin).toBe('');
  });

  it('every bundled photo zooms by its own framing on tiles', () => {
    for (const name of ['Badminton', 'Squash', 'Cricket', 'Football', 'Volleyball']) {
      const { zoom, focus } = sportMeta(name);
      const img = photoOf(<SportPhoto sportName={name} zoomed />)!;
      expect(img.style.transform).toBe(`scale(${zoom})`);
      expect(img.style.transformOrigin).toBe(focus);
    }
  });

  it('passes width and height through, so the browser reserves the space', () => {
    const img = photoOf(<SportPhoto sportName="Basketball" width={104} height={95} />)!;
    expect(img).toHaveAttribute('width', '104');
    expect(img).toHaveAttribute('height', '95');
    const bare = photoOf(<SportPhoto sportName="Basketball" />)!;
    expect(bare).not.toHaveAttribute('width');
    expect(bare).not.toHaveAttribute('height');
  });

  it('merges a className with its own cover and grade classes', () => {
    const img = photoOf(<SportPhoto sportName="Pickleball" className="rounded-md opacity-50" />)!;
    expect(img).toHaveClass('block', 'size-full', 'object-cover', 'rounded-md', 'opacity-50');
  });

  it('matches names regardless of case and spacing, like sportMeta', () => {
    const a = photoOf(<SportPhoto sportName="  table   TENNIS " />)!;
    expect(a).toHaveAttribute('src', sportMeta('Table tennis').photo);
  });
});
