/**
 * Fills the two placeholders of `sw.js`: the files to keep on install (`files`) and a build id made
 * from every built file (`allFiles`, default `files`). Built file names carry a content hash, so
 * any change to the app, even to a page that is not kept on install, changes the id and the
 * worker's bytes, which is what makes browsers install the new version.
 */
export function renderServiceWorker(
  template: string,
  files: readonly string[],
  allFiles: readonly string[] = files,
) {
  for (const file of [...files, ...allFiles]) {
    // The list goes into a single-quoted JSON string in the script: keep it to plain URL paths.
    if (!/^\/[A-Za-z0-9._~/@%+-]+$/.test(file))
      throw new Error(`Unsafe file name for the service worker: ${file}`);
  }
  const sorted = [...files].sort();
  const buildId = hashOf([...new Set(allFiles)].sort().join('\n'));
  const source = template
    .replace('__BUILD_ID__', buildId)
    .replace('__PRECACHE_JSON__', JSON.stringify(sorted));
  return { source, buildId };
}

/** A short, stable fingerprint (cyrb53: not secret, only has to differ when the list differs). */
function hashOf(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/**
 * The files to keep on install: the shell, the manifest and every `/assets/` file `index.html`
 * loads (entry script, preloaded modules and fonts, styles, icon), except image preloads. Nothing else: a lazy page (the staff
 * pages a student never opens) is kept the first time it is asked for, so no one downloads pages
 * they do not use, on the first visit or after each release.
 */
export function precacheList(indexHtml: string): string[] {
  // Not the image preloads: each names the sign-in photo for one kind of screen (`media`), and the
  // page's KEEP message adds the one it used. Keeping both would cost a phone the 212 KB photo it
  // never shows on every new install.
  const html = indexHtml.replace(/<link\b[^>]*>/g, (tag) =>
    /\brel="preload"/.test(tag) && /\bas="image"/.test(tag) ? '' : tag,
  );
  const assets = new Set<string>();
  for (const [, url] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
    if (url && !url.includes('..')) assets.add(url);
  }
  return [...assets, '/index.html', '/manifest.webmanifest'].sort();
}
