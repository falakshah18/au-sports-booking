import { useEffect, type RefObject } from 'react';

/**
 * Publishes an app bar's real height on <html> as a custom property (`name`, in px), kept up to
 * date while the bar grows or shrinks (larger text, a wrapped title, a turned phone), and removed
 * while the bar is not drawn (no height, e.g. `display: none` at this width) and when it unmounts.
 * index.css builds the page's scroll padding from it (`--top-bar-height`), so a control that
 * keyboard focus scrolls to never ends up under a bar taller than its 56 px default.
 * Used by StaffLayout's phone bar and StudentLayout's bar (QA 25-26 Dec 2026); one layout is
 * drawn at a time.
 */
export function usePublishedHeight(ref: RefObject<HTMLElement | null>, name: string) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const root = document.documentElement;
    const publish = () => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) root.style.setProperty(name, `${height}px`);
      else root.style.removeProperty(name);
    };
    publish();
    const resizes = typeof ResizeObserver === 'function' ? new ResizeObserver(publish) : null;
    resizes?.observe(element);
    // A bar hidden by a media query (display: none) has no box to observe: the window resize
    // brings it back when it shows again.
    window.addEventListener('resize', publish);
    return () => {
      resizes?.disconnect();
      window.removeEventListener('resize', publish);
      root.style.removeProperty(name);
    };
  }, [ref, name]);
}
