// As on the terms page: Playfair Display headings, the app's body font for the text.
import { BackLink } from '@/components/BackLink';
import { Skeleton } from '@/components/ui';
import { formatLongDate } from '@/lib/time';
import { DEFAULT_NOTICE, DEFAULT_NOTICE_UPDATED } from './defaultNotice';
import { NoticeBody } from './NoticeBody';
import { usePrivacyNotice } from './queries';

/**
 * Public privacy notice (`/privacy`, #103): works signed out and at every stage. English only for
 * V1 (decision F5). The text is the one a Super admin last published from Privacy notice
 * (`GET /privacy`, 21 Dec 2026); before the first publication, or if it can't be loaded, the
 * built-in notice (`defaultNotice.ts`) shows, so the page always has a notice.
 *
 * "Back" returns to the page the person came from (the terms page that asked them to read a new
 * notice, the profile, sign-in), else to the start page (22 Dec 2026).
 */
export default function PrivacyPage() {
  const notice = usePrivacyNotice();
  const published = notice.data?.body ? notice.data : null;
  const body = published?.body ?? DEFAULT_NOTICE;
  const updated = published?.published_at ?? DEFAULT_NOTICE_UPDATED;

  return (
    <main id="main" className="min-h-dvh bg-canvas font-au-body text-ink">
      {/* Clear of the status bar and the home indicator in the installed app (raters, 22 Dec). */}
      <div className="mx-auto max-w-[42rem] px-5 pt-[max(2rem,calc(env(safe-area-inset-top)+1rem))] pb-[max(2rem,calc(env(safe-area-inset-bottom)+1rem))] md:py-12">
        <BackLink fallback="/" />
        <header className="mt-6 border-b border-line pb-5">
          <p className="text-sm font-medium text-au-red">Ahmedabad University · Sports</p>
          <h1 className="mt-2 font-display text-[2rem] leading-[1.15] font-semibold text-ink md:text-[2.5rem]">
            Privacy notice
          </h1>
          {!notice.isPending && (
            <p className="mt-2 text-sm text-slate">Last updated {formatLongDate(updated)}</p>
          )}
        </header>

        <div className="mt-6">
          {notice.isPending ? (
            <div className="flex flex-col gap-3" aria-busy="true">
              <Skeleton className="h-6 rounded-au" />
              <Skeleton className="h-6 rounded-au" />
              <Skeleton className="h-6 rounded-au" />
            </div>
          ) : (
            <NoticeBody body={body} />
          )}
        </div>
      </div>
    </main>
  );
}
