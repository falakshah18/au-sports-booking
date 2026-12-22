import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTICE } from './defaultNotice';
import { NoticeBody } from './NoticeBody';

/*
 * NoticeBody renders the privacy notice from plain text (21 Dec 2026): "## " is a heading, "- " a
 * bullet, other lines are paragraphs, and emails, https:// links and 079 numbers become links.
 * Text is never rendered as HTML.
 */
function renderBody(body: string) {
  return render(<NoticeBody body={body} />);
}

/** Each top-level block as `tag: text`. */
function blocks(container: HTMLElement): string[] {
  return [...container.firstElementChild!.children].map(
    (el) => `${el.tagName.toLowerCase()}: ${el.textContent}`,
  );
}

describe('NoticeBody structure', () => {
  it('makes "## " a heading, "- " lines one bulleted list and other lines paragraphs', () => {
    const { container } = renderBody(
      '## Who we are\nWe run the app.\n- First point.\n- Second point.\nAfter the list.',
    );
    expect(blocks(container)).toEqual([
      'h2: Who we are',
      'p: We run the app.',
      'ul: First point.Second point.',
      'p: After the list.',
    ]);
    expect(screen.getByRole('heading', { level: 2, name: 'Who we are' })).toBeInTheDocument();
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(2);
  });

  it('splits paragraphs at blank lines and drops the blank lines', () => {
    const { container } = renderBody('One.\n\n\n\nTwo.\n   \nThree.');
    expect(blocks(container)).toEqual(['p: One.', 'p: Two.', 'p: Three.']);
  });

  it('starts a new list after a paragraph or heading between bullets', () => {
    const { container } = renderBody('- a\n- b\nBreak.\n- c\n## H\n- d');
    expect(blocks(container)).toEqual(['ul: ab', 'p: Break.', 'ul: c', 'h2: H', 'ul: d']);
  });

  it('trims each line and the text after the markers', () => {
    const { container } = renderBody(
      '   ##    Spaced heading   \n  -    spaced bullet  \n  text  ',
    );
    expect(blocks(container)).toEqual(['h2: Spaced heading', 'ul: spaced bullet', 'p: text']);
  });

  it('treats markers without their space as text ("##x", "-x", "#")', () => {
    const { container } = renderBody('##No space\n-no space\n# One hash');
    expect(blocks(container)).toEqual(['p: ##No space', 'p: -no space', 'p: # One hash']);
  });

  it.each([
    ['Windows', '## Title\r\nLine one.\r\n\r\n- Bullet\r\n'],
    ['old Mac', '## Title\rLine one.\r\r- Bullet\r'],
  ])('reads %s line endings like Unix ones', (_label, body) => {
    const { container } = renderBody(body);
    expect(blocks(container)).toEqual(['h2: Title', 'p: Line one.', 'ul: Bullet']);
  });

  it('renders nothing for empty or blank text', () => {
    const { container } = renderBody(' \n\r\n ');
    expect(container.firstElementChild!.children).toHaveLength(0);
  });

  it('renders the built-in notice with its seven sections', () => {
    renderBody(DEFAULT_NOTICE);
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(7);
  });
});

describe('NoticeBody links', () => {
  it('turns emails into mail links', () => {
    renderBody('Write to sports@ahduni.edu.in or a.b+c@mail.ahduni.edu.in today.');
    expect(screen.getByRole('link', { name: 'sports@ahduni.edu.in' })).toHaveAttribute(
      'href',
      'mailto:sports@ahduni.edu.in',
    );
    expect(screen.getByRole('link', { name: 'a.b+c@mail.ahduni.edu.in' })).toHaveAttribute(
      'href',
      'mailto:a.b+c@mail.ahduni.edu.in',
    );
    expect(screen.getByText(/Write to/).textContent).toBe(
      'Write to sports@ahduni.edu.in or a.b+c@mail.ahduni.edu.in today.',
    );
  });

  it('turns https:// links into new-tab links, leaving out a trailing full stop or bracket', () => {
    renderBody(
      'See the procedure (https://ahduni.edu.in/institutional-compliance/). Or https://ahduni.edu.in/a?b=1.',
    );
    const [first, second] = screen.getAllByRole('link');
    expect(first).toHaveAttribute('href', 'https://ahduni.edu.in/institutional-compliance/');
    expect(first).toHaveTextContent('ahduni.edu.in/institutional-compliance');
    expect(first).toHaveAttribute('target', '_blank');
    expect(first).toHaveAttribute('rel', 'noopener noreferrer');
    expect(second).toHaveAttribute('href', 'https://ahduni.edu.in/a?b=1');
    expect(screen.getByText(/See the procedure/).textContent).toBe(
      'See the procedure (ahduni.edu.in/institutional-compliance). Or ahduni.edu.in/a?b=1.',
    );
  });

  it.each([
    ['079 6191 1001', 'tel:+917961911001'],
    ['07961911001', 'tel:+917961911001'],
    ['79 6191 1001', 'tel:+917961911001'],
  ])('turns the Ahmedabad number %s into a phone link', (number, href) => {
    renderBody(`Call ${number} for help.`);
    expect(screen.getByRole('link', { name: number })).toHaveAttribute('href', href);
  });

  it('links in bullets too', () => {
    renderBody('- Email sports@ahduni.edu.in\n- Call 079 6191 1001');
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]).getByRole('link')).toHaveAttribute(
      'href',
      'mailto:sports@ahduni.edu.in',
    );
    expect(within(items[1]).getByRole('link')).toHaveAttribute('href', 'tel:+917961911001');
  });

  it('never links headings', () => {
    renderBody('## Contact sports@ahduni.edu.in');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it.each([
    ['http:// (not secure)', 'http://evil.example/x'],
    ['javascript:', 'javascript:alert(1)'],
    ['data:', 'data:text/html,<script>alert(1)</script>'],
    ['a protocol-relative address', '//evil.example'],
  ])('does not link %s addresses', (_label, address) => {
    renderBody(`Go to ${address} now.`);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText(`Go to ${address} now.`)).toBeInTheDocument();
  });
});

describe('NoticeBody never renders HTML', () => {
  it.each([
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<a href="javascript:alert(1)">Click</a>',
    '<b>bold</b> &amp; <i>italic</i>',
  ])('shows %s as text', (html) => {
    const { container } = renderBody(`## Heading ${html}\n${html}\n- ${html}`);
    expect(container.querySelector('script, img, b, i')).toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.getByRole('heading')).toHaveTextContent(`Heading ${html}`);
    expect(screen.getByText(html, { selector: 'p' })).toBeInTheDocument();
    expect(screen.getByText(html, { selector: 'li' })).toBeInTheDocument();
  });

  it('makes only its own https: or mailto: links out of an HTML link, never nested ones', () => {
    renderBody('<a href="https://evil.example">sports@ahduni.edu.in</a>');
    const links = screen.getAllByRole('link');
    for (const link of links) {
      expect(link.getAttribute('href')).toMatch(/^(mailto:|https:\/\/)/);
    }
    expect(document.querySelector('a a')).toBeNull();
    // The angle brackets stay on screen as text.
    expect(document.querySelector('p')!.textContent).toContain('<a href=');
  });
});
