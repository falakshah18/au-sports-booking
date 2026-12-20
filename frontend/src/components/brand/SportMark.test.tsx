import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SportMark } from './SportMark';
import { initialsFor, sportMeta } from './sportMeta';

describe('sportMeta', () => {
  it('knows the ten AU sports, ignoring case and extra spaces', () => {
    expect(sportMeta('Badminton').initials).toBe('Bd');
    expect(sportMeta('  table   TENNIS ').initials).toBe('Tt');
    expect(sportMeta('Cricket nets').initials).toBe('Cr');
    expect(sportMeta('Cricket').where).toBe('Sports Complex');
    expect(sportMeta('Badminton').photo).toBeTruthy();
    expect(sportMeta('Badminton').caption).toBe('Badminton hall, University Centre, Level 1');
  });

  it('knows the production names, including the shared tennis court', () => {
    expect(sportMeta('Table Tennis').initials).toBe('Tt');
    expect(sportMeta('Tennis / Pickleball').initials).toBe('Tp');
    expect(sportMeta('Tennis / Pickleball').photo).toBe(sportMeta('Lawn tennis').photo);
    expect(sportMeta('Tennis').initials).toBe('Tn');
  });

  it('falls back to the first sport of an unknown shared name', () => {
    expect(sportMeta('Lawn tennis / Pickleball').initials).toBe('Lt');
  });

  it('gives a sport added later initials and no photo', () => {
    expect(sportMeta('Kabaddi')).toEqual({
      initials: 'Ka',
      where: '',
      photo: null,
      caption: 'Kabaddi',
    });
    expect(sportMeta('Ultimate frisbee').initials).toBe('Uf');
  });

  it('never throws on odd names', () => {
    expect(initialsFor('')).toBe('');
    expect(initialsFor('   ')).toBe('');
    expect(initialsFor('X')).toBe('X');
    expect(initialsFor('<script>')).toBe('<s');
  });
});

describe('SportMark', () => {
  it('is decorative and draws the initials', () => {
    const { container } = render(<SportMark sportName="Squash" />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('focusable', 'false');
    expect(svg.textContent).toBe('Sq');
  });

  it('drops the inner rule below 36px', () => {
    const small = render(<SportMark sportName="Squash" size={28} />).container;
    const big = render(<SportMark sportName="Squash" size={44} />).container;
    expect(small.querySelectorAll('path')).toHaveLength(1);
    expect(big.querySelectorAll('path')).toHaveLength(2);
  });

  it('fills red with a gold rule when on, and greys out when off', () => {
    const on = render(<SportMark sportName="Squash" mode="on" size={54} />).container;
    const [outer, inner] = on.querySelectorAll('path');
    expect(outer).toHaveAttribute('fill', '#801214');
    expect(inner).toHaveAttribute('stroke', '#AE9562');
    const off = render(<SportMark sportName="Squash" mode="off" />).container;
    expect(off.querySelector('text')).toHaveAttribute('fill', '#9A9590');
  });
});
