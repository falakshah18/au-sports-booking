import { cn } from '@/lib/cn';

/** The Centre for Learning Futures page (Ahmedabad University). */
export const CLEF_PAGE_URL =
  'https://ahduni.edu.in/academics/schools-centres/centre-for-learning-futures/';

/**
 * The credit line that ends every page: "Developed by the Centre for Learning Futures", the same
 * words the sign-in page's help footer has (LoginPage). It sits at the end of the page's own
 * content, inside the scroll area, so the bottom tabs, a decision bar, a toast or the install card
 * stay clear of it — the page's bottom padding (StudentLayout / StaffLayout / OnboardingLayout)
 * already keeps that room, and is not changed by it.
 *
 * Its layouts give it the bottom of the page: the page content grows to fill the window (a
 * `flex-1` column), so on a short page the credit sits at the bottom of the screen instead of
 * floating under the content halfway down, and on a long page it ends the content and scrolls
 * with it (30 Dec 2026, the owner's screenshot of ID checks).
 *
 * A `<footer>` inside `<main>` is not a `contentinfo` landmark (HTML-AAM), so it adds no second
 * banner-like landmark to the page. Only the name is linked ("Developed by the Centre for
 * Learning Futures" — "the" stays outside the underline, 30 Dec 2026), so the control's text is
 * exactly the name; its `::after` gives it a 40px tap area without a second line, which is what
 * WCAG 2.5.8 asks (24px) and what the sign-in footer's links get.
 */
export function SiteCredit({ className }: { className?: string }) {
  return (
    <footer
      data-site-credit=""
      className={cn(
        'mt-10 border-t border-line pt-5 text-center text-[0.8125rem] leading-5 text-slate',
        className,
      )}
    >
      <p>
        <span>Developed by the </span>
        <a
          href={CLEF_PAGE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="relative rounded-au font-semibold text-charcoal underline decoration-line-strong underline-offset-[3px] after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-[''] hover:text-au-red hover:decoration-au-red focus-visible:outline-offset-1"
        >
          Centre for Learning Futures
        </a>
      </p>
    </footer>
  );
}
