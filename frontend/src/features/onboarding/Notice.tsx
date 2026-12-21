import '@fontsource/roboto/latin-400.css';
import { type ReactNode } from 'react';

/**
 * The formal notice the ID-check status pages share (waiting, photos not accepted, renewal;
 * 21 Dec 2026): one white sheet with an AU Red top rule, the Sports Office named above a Playfair
 * title, then plain text. Read like a letter from the University, not an app screen: no hero icon,
 * tinted boxes or step timelines.
 */
export function NoticeSheet({
  title,
  lede,
  children,
}: {
  title: ReactNode;
  lede?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <article className="mt-2 border border-line border-t-[3px] border-t-au-red bg-white px-6 py-8 font-au-body text-ink md:mt-10 md:px-10 md:py-10">
      <p className="text-sm font-medium text-au-red">Ahmedabad University · Sports Office</p>
      <h1 className="mt-2 font-display text-[1.875rem] leading-[1.15] font-semibold md:text-[2.25rem]">
        {title}
      </h1>
      {lede && <p className="mt-3 text-[1.0625rem] leading-relaxed text-charcoal">{lede}</p>}
      {children}
    </article>
  );
}

/** Label and value rows under a hairline, like a letter's reference block. */
export function NoticeRows({ children }: { children: ReactNode }) {
  return <dl className="mt-7 border-t border-line text-[0.9375rem]">{children}</dl>;
}

export function NoticeRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 border-b border-line py-3 sm:grid-cols-[8.5rem_1fr] sm:gap-3">
      <dt className="text-slate">{label}</dt>
      <dd className="min-w-0 font-medium [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/** A quoted message from staff, set off by an AU Red rule. */
export function NoticeQuote({ label, children }: { label: string; children: ReactNode }) {
  return (
    <figure className="mt-6 border-l-[3px] border-au-red pl-4">
      <figcaption className="text-sm text-slate">{label}</figcaption>
      {/* Staff-written: a pasted link must wrap on a phone, and RTL text keeps its direction. */}
      <blockquote
        dir="auto"
        className="mt-1 text-[1.0625rem] leading-relaxed [overflow-wrap:anywhere]"
      >
        {children}
      </blockquote>
    </figure>
  );
}
