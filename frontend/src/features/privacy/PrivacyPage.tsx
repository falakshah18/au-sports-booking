// AU's web typography (ahduni.edu.in), as on the terms page: Playfair Display headings, Roboto text.
import '@fontsource/roboto/latin-400.css';
import '@fontsource/roboto/latin-500.css';
import { ChevronLeft } from 'lucide-react';
import { Link } from 'react-router';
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
 */
export default function PrivacyPage() {
  const notice = usePrivacyNotice();
  const published = notice.data?.body ? notice.data : null;
  const body = published?.body ?? DEFAULT_NOTICE;
  const updated = published?.published_at ?? DEFAULT_NOTICE_UPDATED;

  return (
    <main id="main" className="min-h-dvh bg-canvas font-au-body text-ink">
      <div className="mx-auto max-w-[42rem] px-5 py-8 md:py-12">
        <Link to="/" className="inline-flex min-h-11 items-center gap-1 font-medium text-au-red">
          <ChevronLeft aria-hidden="true" size={20} strokeWidth={2} />
          Back to AU Sports Booking
        </Link>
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
