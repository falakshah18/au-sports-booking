/**
 * Fills the two placeholders of `sw.js`: the list of built files to keep and a build id made from
 * that list. Built file names carry a content hash, so any change to the app changes the id and
 * the worker's bytes, which is what makes browsers install the new version.
 */
export function renderServiceWorker(template: string, files: readonly string[]) {
  for (const file of files) {
    // The list goes into a single-quoted JSON string in the script: keep it to plain URL paths.
    if (!/^\/[A-Za-z0-9._~/@%+-]+$/.test(file))
      throw new Error(`Unsafe file name for the service worker: ${file}`);
  }
  const sorted = [...files].sort();
  const buildId = hashOf(sorted.join('\n'));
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
