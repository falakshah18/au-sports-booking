import { Fragment, type ReactNode } from 'react';

/**
 * Renders a privacy notice written as plain text (never as HTML, so nothing typed can run): a line
 * starting `## ` is a section heading, consecutive lines starting `- ` are a bulleted list, and
 * other lines are paragraphs (a blank line separates them). Email addresses, `https://` links and
 * the Help Desk number become links.
 */

const LINK_PATTERN =
  /([\w.+-]+@[\w-]+(?:\.[\w-]+)+)|(https:\/\/[^\s)]+[^\s).,;:])|(\b0?79\s?\d{4}\s?\d{4}\b)/g;

const LINK_CLASS =
  'font-medium text-au-red underline decoration-au-red/40 underline-offset-[3px] hover:decoration-au-red [overflow-wrap:anywhere]';

function linkify(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(LINK_PATTERN)) {
    const [whole, email, url, phone] = match;
    const at = match.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    if (email) {
      parts.push(
        <a key={at} className={LINK_CLASS} href={`mailto:${email}`}>
          {email}
        </a>,
      );
    } else if (url) {
      parts.push(
        <a key={at} className={LINK_CLASS} href={url} target="_blank" rel="noopener noreferrer">
          {url.replace(/^https:\/\//, '').replace(/\/$/, '')}
        </a>,
      );
    } else if (phone) {
      parts.push(
        <a key={at} className={LINK_CLASS} href={`tel:+91${phone.replace(/^0|\s/g, '')}`}>
          {phone}
        </a>,
      );
    }
    last = at + whole.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string };

function parseNotice(body: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('## ')) {
      blocks.push({ kind: 'heading', text: line.slice(3).trim() });
    } else if (line.startsWith('- ')) {
      const prev = blocks.at(-1);
      if (prev?.kind === 'list') prev.items.push(line.slice(2).trim());
      else blocks.push({ kind: 'list', items: [line.slice(2).trim()] });
    } else {
      blocks.push({ kind: 'paragraph', text: line });
    }
  }
  return blocks;
}

export function NoticeBody({ body }: { body: string }) {
  const blocks = parseNotice(body);
  return (
    // wrap-anywhere: a long word or link breaks instead of pushing the page sideways (raters).
    <div className="min-w-0 text-[1.0625rem] leading-[1.65] wrap-anywhere text-ink">
      {blocks.map((block, index) => (
        <Fragment key={index}>
          {block.kind === 'heading' ? (
            <h2 className="mt-8 min-w-0 border-t border-line pt-6 font-display text-[1.375rem] leading-snug font-semibold wrap-anywhere text-ink first:mt-0 first:border-t-0 first:pt-0">
              {block.text}
            </h2>
          ) : block.kind === 'list' ? (
            <ul className="mt-3 ml-5 flex list-disc flex-col gap-2.5 marker:text-au-red">
              {block.items.map((item, i) => (
                <li key={i} className="pl-1">
                  {linkify(item)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3">{linkify(block.text)}</p>
          )}
        </Fragment>
      ))}
    </div>
  );
}
