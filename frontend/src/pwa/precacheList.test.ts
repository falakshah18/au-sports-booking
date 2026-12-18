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
