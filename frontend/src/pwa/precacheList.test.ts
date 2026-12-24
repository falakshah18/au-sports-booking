/**
 * Which built files the service worker keeps on install (ADR-015, cost note in ADR-016): the shell,
 * the manifest and the files `index.html` loads. Every other file (a student never opens the staff
 * pages) is kept the first time the page asks for it, so no one downloads pages they never use.
 */
import { describe, expect, it } from 'vitest';
import { precacheList } from './buildServiceWorker';

const html = `<!doctype html><html><head>
<link rel="icon" href="/assets/icon-AbC1.svg" />
<link rel="manifest" href="/manifest.webmanifest" />
<script type="module" crossorigin src="/assets/index-Bo84.js"></script>
<link rel="modulepreload" crossorigin href="/assets/react-Dk2.js">
<link rel="stylesheet" crossorigin href="/assets/index-BcMz.css">
</head><body><div id="root"></div></body></html>`;

describe('precacheList', () => {
  it('is the shell, the manifest and what index.html loads', () => {
    expect(precacheList(html)).toEqual([
      '/assets/icon-AbC1.svg',
      '/assets/index-BcMz.css',
      '/assets/index-Bo84.js',
      '/assets/react-Dk2.js',
      '/index.html',
      '/manifest.webmanifest',
    ]);
  });

  it('never lists a file twice, nor anything outside /assets/', () => {
    const twice = `${html}<script src="/assets/index-Bo84.js"></script><a href="/api/v1/me">x</a>
      <img src="https://cdn.example/x.png"><script src="/assets/../secret.js"></script>`;
    const list = precacheList(twice);
    expect(new Set(list).size).toBe(list.length);
    expect(list.some((url) => url.startsWith('/api') || url.includes('..'))).toBe(false);
    expect(list.some((url) => url.startsWith('http'))).toBe(false);
  });
});

/*
 * index.html preloads the sign-in photo for the screen it is on (cross-browser report, 23 Dec
 * 2026: LCP). The worker must not keep both photos on install: a phone would download the 212 KB
 * landscape photo it never shows (and a desktop the portrait one) on every new install.
 */
describe('precacheList and media-dependent image preloads', () => {
  const withPreloads = `${html}
<link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/playfair-display-latin-700-normal-X1.woff2" />
<link rel="preload" as="image" type="image/webp" fetchpriority="high" media="(max-width: 1023px) and (max-aspect-ratio: 4/5)" href="/assets/university-centre-aerial-portrait-P1.webp" />
<link
  rel="preload"
  as="image"
  media="not all and (max-width: 1023px) and (max-aspect-ratio: 4/5)"
  href="/assets/university-centre-aerial-L1.webp"
/>`;

  it('skips image preloads (the page keeps the one it used) but keeps preloaded fonts', () => {
    const list = precacheList(withPreloads);
    expect(list).toContain('/assets/playfair-display-latin-700-normal-X1.woff2');
    expect(list.some((url) => url.includes('university-centre-aerial'))).toBe(false);
  });

  it('still keeps an icon or script that sits next to an image preload', () => {
    const list = precacheList(withPreloads);
    expect(list).toEqual(
      expect.arrayContaining(['/assets/icon-AbC1.svg', '/assets/index-Bo84.js']),
    );
  });
});
