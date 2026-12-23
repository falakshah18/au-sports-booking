import { useEffect } from 'react';

export const APP_NAME = 'Ahmedabad University Sports Booking';

/** "<page> · Ahmedabad University Sports Booking", or the app name alone. */
export function fullTitle(page?: string | null): string {
  return page ? `${page} · ${APP_NAME}` : APP_NAME;
}

/**
 * Names the browser tab. Writes `document.title`, which renames index.html's own `<title>` (the one
 * shown before the script runs) rather than adding a second one: React 19 hoists a rendered
 * `<title>` into `<head>` beside it, so every page had two (invalid HTML, and some link-preview
 * bots read the last one).
 */
export function useDocumentTitle(page?: string | null) {
  const title = fullTitle(page);
  useEffect(() => {
    document.title = title;
  }, [title]);
}
