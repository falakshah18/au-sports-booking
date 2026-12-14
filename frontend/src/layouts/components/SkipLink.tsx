import type { MouseEvent } from 'react';

/**
 * First focusable element on every page (WCAG 2.4.1). Moves focus into `<main id="main">` itself
 * (made focusable with tabindex="-1"), so the next Tab starts in the page content in every
 * browser: following "#main" alone leaves focus where it was in some (Safari) and changes the URL.
 */
export function SkipLink() {
  function skip(event: MouseEvent<HTMLAnchorElement>) {
    const main = document.getElementById('main');
    if (!main) return;
    event.preventDefault();
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    main.focus();
  }

  return (
    <a
      href="#main"
      onClick={skip}
      className="sr-only z-[70] rounded-lg bg-white px-4 py-3 font-semibold text-au-red shadow-lg focus:not-sr-only focus:fixed focus:min-h-11 focus:top-2 focus:left-2"
    >
      Skip to main content
    </a>
  );
}
