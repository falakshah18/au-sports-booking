import { type ReactNode } from 'react';
import { SiteCredit } from '@/components/brand/SiteCredit';

/**
 * The public pages' look (as the privacy notice): the University line in red, a Playfair page
 * heading, one or two sentences and the way on. For the not-found and error pages, which may show
 * signed out, before any layout, or with the router itself in error.
 */
export function ErrorPageLayout({
  title,
  text,
  actions,
}: {
  title: string;
  text: ReactNode;
  actions: ReactNode;
}) {
  return (
    <main id="main" className="flex min-h-dvh flex-col bg-canvas text-ink">
      {/* Clears the status bar in the installed app on an iPhone (safe area). */}
      <div className="mx-auto flex w-full max-w-[42rem] flex-1 flex-col px-5 pt-[max(2rem,calc(env(safe-area-inset-top)+1rem))] pb-10 md:pt-16">
        <p className="text-sm font-semibold text-au-red">Ahmedabad University · Sports</p>
        <h1 className="mt-2 font-display text-[2rem] leading-[1.15] font-semibold text-ink md:text-[2.5rem]">
          {title}
        </h1>
        <p className="mt-3 max-w-[34rem] text-base leading-[1.5] text-charcoal">{text}</p>
        <div className="mt-6 flex flex-wrap gap-3">{actions}</div>
        {/* The credit keeps the bottom of the window on a short page (30 Dec 2026). */}
        <div className="flex-1" />
        <SiteCredit className="mt-10 text-left" />
      </div>
    </main>
  );
}
