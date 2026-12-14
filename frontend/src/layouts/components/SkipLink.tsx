/** "Skip to main content" for keyboard users; every layout renders <main id="main">. */
export function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only z-[70] rounded-lg bg-white px-4 py-3 font-semibold text-au-red shadow-lg focus:not-sr-only focus:fixed focus:min-h-11 focus:top-2 focus:left-2"
    >
      Skip to main content
    </a>
  );
}
