import { fireEvent } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';

/**
 * jsdom never fetches images, and ID decisions wait for both photos to load: every ID photo that
 * appears (or changes its `src`) gets a `load`, as in a browser. `hold()` stops that for the rest
 * of a test, which then fires `load` / `error` itself.
 */
export function autoLoadIdPhotos() {
  let observer: MutationObserver | undefined;

  const load = (node: Node) => {
    if (!(node instanceof Element)) return;
    const images = node.matches('img') ? [node] : [...node.querySelectorAll('img')];
    for (const image of images) {
      if (image.getAttribute('src')?.includes('/id-card/')) fireEvent.load(image);
    }
  };

  beforeEach(() => {
    observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes') load(record.target);
        else record.addedNodes.forEach(load);
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
  });
  afterEach(() => observer?.disconnect());

  return { hold: () => observer?.disconnect() };
}
