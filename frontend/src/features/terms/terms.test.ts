import { describe, expect, it } from 'vitest';
import { termsParagraphs } from './terms';

describe('termsParagraphs', () => {
  it('splits the text into paragraphs at blank lines', () => {
    expect(termsParagraphs('One.\n\nTwo.\n\n\nThree.')).toEqual(['One.', 'Two.', 'Three.']);
  });

  it('keeps a single line break inside its paragraph', () => {
    expect(termsParagraphs('Line one\nline two\n\nNext')).toEqual(['Line one\nline two', 'Next']);
  });

  it('treats Windows (CRLF) and old Mac (CR) line endings like \\n', () => {
    expect(termsParagraphs('One.\r\n\r\nTwo.\r\nstill two.')).toEqual(['One.', 'Two.\nstill two.']);
    expect(termsParagraphs('One.\r\rTwo.')).toEqual(['One.', 'Two.']);
  });

  it('counts a line of only spaces or tabs as blank, and trims each paragraph', () => {
    expect(termsParagraphs('  One.  \n \t \n  Two.  ')).toEqual(['One.', 'Two.']);
  });

  it.each([
    ['empty', ''],
    ['only whitespace', '  \n\n \r\n\t '],
    ['null', null],
    ['undefined', undefined],
  ])('gives [] for %s text', (_label, text) => {
    expect(termsParagraphs(text)).toEqual([]);
  });

  it('keeps any characters as plain text (no markup is interpreted)', () => {
    expect(termsParagraphs('<b>Bold?</b>\n\nशुल्क 🏸')).toEqual(['<b>Bold?</b>', 'शुल्क 🏸']);
  });
});
