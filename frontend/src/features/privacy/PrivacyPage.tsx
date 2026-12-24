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
 * Since 24 Dec 2026 the notice sits in the terms shell (the red `OnboardingLayout` app bar: the
 * University logo, the account menu when signed in), so the page itself is an `<article>` inside
 * the layout's `<main>` — it has no landmark of its own.
 *
 * "Back" returns to the page the person came from (the terms page that asked them to read a new
 * notice, the profile, sign-in), else to the start page (22 Dec 2026). It stays in the page, not
 * the app bar: the bar's logo is not a link and has no back button, and the installed app has no
 * browser chrome — without this link a signed-out reader in the PWA would have no way back.
 */
export default function PrivacyPage() {
  const notice = usePrivacyNotice();
  const published = notice.data?.body ? notice.data : null;
  const body = published?.body ?? DEFAULT_NOTICE;
  const updated = published?.published_at ?? DEFAULT_NOTICE_UPDATED;

  return (
    <article className="mx-auto max-w-[42rem] font-au-body text-ink">
      <BackLink fallback="/" className="mb-3" />
      <header className="border-b border-line pb-5">
        <p className="text-sm font-medium text-au-red">Ahmedabad University · Sports</p>
        <h1
          tabIndex={-1}
          className="mt-2 font-display text-[2rem] leading-[1.15] font-semibold text-ink focus:outline-none md:text-[2.5rem]"
        >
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
    </article>
  );
}
