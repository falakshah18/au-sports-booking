import { BookOpen, ChevronDown, Clock } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { can } from '@/auth/permissions';
import { useSession } from '@/auth/useSession';
import { Card, PageHeader } from '@/components/ui';
import { GUIDES, fillGuideText } from './content';

/** Help & how-to: short, task-by-task guides, showing only what the signed-in role can do. */
export default function HelpPage() {
  const { me } = useSession();
  const { hash } = useLocation();
  const guides = GUIDES.filter(
    (g) => (!g.permission || can(me, g.permission)) && !(g.hideWith && can(me, g.hideWith)),
  );
  const fill = (text: string) => fillGuideText(text, me?.settings ?? {});

  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView?.();
  }, [hash]);

  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Help & how-to"
        subtitle="Short guides for each task. Each takes about 2 minutes to read."
      />
      <ul className="flex flex-col gap-3">
        {guides.map((guide) => (
          <Card as="li" padding="none" key={guide.id} id={guide.id}>
            <details className="group" open={hash === `#${guide.id}` || undefined}>
              <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-3 md:px-5 [&::-webkit-details-marker]:hidden">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-gold-tint text-gold-dark">
                  <BookOpen aria-hidden="true" size={22} strokeWidth={2} />
                </span>
                <span className="flex-1 font-semibold text-ink">{guide.title}</span>
                <span className="hidden items-center gap-1 text-sm text-slate sm:flex">
                  <Clock aria-hidden="true" size={16} strokeWidth={2} />2 min
                </span>
                <ChevronDown
                  aria-hidden="true"
                  size={20}
                  strokeWidth={2}
                  className="text-slate transition-transform group-open:rotate-180"
                />
              </summary>
              <div className="flex flex-col gap-3 border-t border-line px-4 py-4 md:px-5">
                <p className="text-ink">{fill(guide.summary)}</p>
                <ol className="ml-5 flex list-decimal flex-col gap-2 text-ink marker:font-semibold marker:text-au-red">
                  {guide.steps.map((step) => (
                    <li key={step} className="pl-1">
                      {fill(step)}
                    </li>
                  ))}
                </ol>
                {guide.whatStudentsSee && (
                  <section aria-label="What students see">
                    <h2 className="font-semibold text-ink">What students see</h2>
                    <p className="text-ink">{fill(guide.whatStudentsSee)}</p>
                  </section>
                )}
                {guide.ifSomethingGoesWrong && (
                  <section aria-label="If something goes wrong">
                    <h2 className="font-semibold text-ink">If something goes wrong</h2>
                    <ul className="ml-5 list-disc text-ink">
                      {guide.ifSomethingGoesWrong.map((t) => (
                        <li key={t}>{fill(t)}</li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            </details>
          </Card>
        ))}
      </ul>
      <p className="mt-6 text-[0.9375rem] text-slate">
        Still stuck? Ask a Super admin in the sports office.
      </p>
      <p className="mt-2 text-[0.9375rem]">
        <Link
          to="/privacy"
          className="inline-flex min-h-11 items-center font-semibold text-au-red underline"
        >
          How we use your data
        </Link>
      </p>
    </div>
  );
}
