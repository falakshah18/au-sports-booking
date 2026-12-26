import { act, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePublishedHeight } from './usePublishedHeight';

/*
 * One hook for every app bar that grows with the text (QA 26 Dec 2026, round 4): StaffLayout's
 * phone bar and StudentLayout's bar publish their real height on <html> with it, and index.css
 * builds the page's scroll padding from it (`--top-bar-height`), so keyboard focus never lands
 * under a bar taller than 56 px.
 */
const observers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = [];
let height = 56;

beforeEach(() => {
  observers.length = 0;
  height = 56;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      entry: { callback: ResizeObserverCallback; targets: Element[] };
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: [] };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.push(target);
      }
      unobserve() {}
      disconnect() {
        this.entry.targets = [];
      }
    },
  );
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.tagName === 'HEADER' ? new DOMRect(0, 0, 393, height) : new DOMRect();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.style.removeProperty('--test-bar-height');
});

function Bar() {
  const ref = useRef<HTMLElement>(null);
  usePublishedHeight(ref, '--test-bar-height');
  return <header ref={ref}>Bar</header>;
}

const published = () => document.documentElement.style.getPropertyValue('--test-bar-height');
const resize = (next: number) => {
  height = next;
  act(() => {
    for (const o of observers) if (o.targets.length) o.callback([], {} as ResizeObserver);
  });
};

describe('usePublishedHeight', () => {
  it("writes the element's height on <html>, and again whenever it changes", () => {
    render(<Bar />);
    expect(published()).toBe('56px');
    resize(121.5);
    expect(published()).toBe('121.5px');
  });

  it('removes it while the element is not drawn (no height), also after a window resize', () => {
    render(<Bar />);
    height = 0;
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(published()).toBe('');
    resize(64);
    expect(published()).toBe('64px');
  });

  it('removes it when the element goes (the layout unmounts)', () => {
    const view = render(<Bar />);
    expect(published()).toBe('56px');
    view.unmount();
    expect(published()).toBe('');
    expect(observers.every((o) => o.targets.length === 0)).toBe(true);
  });
});
