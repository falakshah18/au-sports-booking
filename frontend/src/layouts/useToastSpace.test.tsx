import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Sheet, ToastProvider, useToast } from '@/components/ui';
import type { ToastApi } from '@/components/ui/toast/toastContext';
import { findToastStack, TOAST_SPACE, toastSpaceFor, useToastSpace } from './useToastSpace';

/*
 * F-10 (cross-browser run, 25 Dec 2026): "A new version of the app is ready / Reload" stays until it
 * is answered, and on a desktop it sat over the sign-in footer's Privacy link. While a toast shows,
 * the page now keeps room at its bottom as tall as the toasts, as it does for the install card:
 * `--toast-space` on <html>. jsdom has no layout, so the stack's box is set by hand.
 *
 * Round 2 (f-2): the room was measured from the stack's top, and nothing measured again when the
 * stack moved without changing size: bottom tabs or a decision bar mounting change --toast-offset,
 * which lifts the stack 64 or 141 px. Signed in from /login with a toast up, Book a court kept 64 px
 * too little room. Now only the stack's height is measured; its lift from the bottom of the screen
 * is CSS (--toast-lift, which follows --toast-offset), so a move needs no new measurement.
 */
const ROOM = (height: number) => `calc(${height}px + var(--toast-lift) + 12px)`;

const toastSpace = () => document.documentElement.style.getPropertyValue(TOAST_SPACE);

let api: ToastApi;
function Page() {
  useToastSpace();
  const toast = useToast();
  useEffect(() => {
    api = toast;
  }, [toast]);
  return (
    <main>
      <h1>Sign in</h1>
    </main>
  );
}

/** The stack's box: a 56px toast 24px above the bottom of an 800px screen, or nothing. */
let stackBox = { top: 0, height: 0 };

beforeEach(() => {
  stackBox = { top: 0, height: 0 };
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this === findToastStack()) return new DOMRect(0, stackBox.top, 1366, stackBox.height);
    return new DOMRect();
  });
});

afterEach(() => vi.restoreAllMocks());

describe('toastSpaceFor', () => {
  it('no toast: no room', () => {
    expect(toastSpaceFor(0)).toBeNull();
    expect(toastSpaceFor(0.4)).toBeNull();
  });

  it("the stack's height, its lift from the bottom of the screen (CSS) and a 12px gap", () => {
    expect(toastSpaceFor(56)).toBe(ROOM(56));
    expect(toastSpaceFor(175.2)).toBe(ROOM(176));
  });
});

describe('findToastStack', () => {
  it("finds ToastProvider's stack (the box around its two live regions)", () => {
    render(
      <ToastProvider>
        <p>page</p>
      </ToastProvider>,
    );
    const stack = findToastStack();
    expect(stack).not.toBeNull();
    expect(stack!.querySelector(':scope > [aria-live="assertive"]')).not.toBeNull();
    expect(stack!.querySelector(':scope > [aria-live="polite"]')).not.toBeNull();
  });

  it("never a sheet's toast slot, nor a page's own status line", () => {
    render(
      <ToastProvider>
        <p role="status" aria-live="polite">
          Signing you in…
        </p>
        <Sheet open title="Book" onClose={() => {}}>
          <p>sheet</p>
        </Sheet>
      </ToastProvider>,
    );
    const stack = findToastStack();
    expect(stack).not.toBeNull();
    expect(stack!.closest('[role="dialog"]')).toBeNull();
  });
});

describe('useToastSpace', () => {
  it('keeps room while a toast shows, and frees it when the toast goes', async () => {
    render(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    expect(toastSpace()).toBe('');
    stackBox = { top: 720, height: 56 };
    // The stack is watched for toasts added and removed (a MutationObserver: a microtask later).
    await act(async () => {
      api.show({ id: 'app-update', message: 'A new version of the app is ready.' });
      await Promise.resolve();
    });
    expect(screen.getByText('A new version of the app is ready.')).toBeInTheDocument();
    expect(toastSpace()).toBe(ROOM(56));
    stackBox = { top: 776, height: 0 };
    await act(async () => {
      api.dismiss('app-update');
      await Promise.resolve();
    });
    expect(toastSpace()).toBe('');
  });

  it('measures again when the window changes size', () => {
    render(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    stackBox = { top: 720, height: 56 };
    act(() => {
      api.show({ id: 'a', message: 'One', duration: Infinity });
    });
    stackBox = { top: 640, height: 136 };
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(toastSpace()).toBe(ROOM(136));
  });

  it('the stack moving without changing size (tabs or a decision bar) needs no new measurement', async () => {
    render(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    stackBox = { top: 750, height: 94 };
    await act(async () => {
      api.show({ id: 'install-card-failed', tone: 'danger', message: 'Could not load.' });
      await Promise.resolve();
    });
    const before = toastSpace();
    expect(before).toBe(ROOM(94));
    // Book a court mounts its bottom tabs: --toast-offset lifts the stack 64 px. Nothing the hook
    // watches fires (same size, same toasts), and the room still follows: it is the stack's lift
    // from the bottom (CSS) plus its height, not a distance measured from its old top.
    stackBox = { top: 686, height: 94 };
    expect(toastSpace()).toBe(before);
    expect(toastSpace()).toContain('var(--toast-lift)');
  });

  it('frees the room when the page goes', async () => {
    const view = render(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    stackBox = { top: 720, height: 56 };
    await act(async () => {
      api.show({ id: 'a', message: 'One', duration: Infinity });
      await Promise.resolve();
    });
    expect(toastSpace()).not.toBe('');
    view.unmount();
    expect(toastSpace()).toBe('');
  });
});

/*
 * --toast-lift (index.css) is the stack's distance from the bottom of the screen: it must say the
 * same as ToastProvider's own `bottom` classes, at both sizes, or the room is off by the difference.
 */
// CSS imports are empty under Vitest (`css: false`), so the stylesheet is read from disk.
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { readFileSync } = (await import('node:fs')) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const css = readFileSync(`${cwd}/src/styles/index.css`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const squash = (value: string) => value.replace(/\s+/g, '');

/** The value of `--toast-lift` on `:root`, outside any at-rule or inside `@media <query>`. */
function liftIn(query: string | null): string | undefined {
  let text: string;
  if (query) {
    // Every block for that query (the stylesheet keeps rules by topic, so there can be several).
    text = '';
    for (
      let at = css.indexOf(`@media ${query} {`);
      at >= 0;
      at = css.indexOf(`@media ${query} {`, at + 1)
    ) {
      let depth = 0;
      let end = css.indexOf('{', at);
      const start = end + 1;
      for (; end < css.length; end += 1) {
        if (css[end] === '{') depth += 1;
        else if (css[end] === '}' && --depth === 0) break;
      }
      text += `${css.slice(start, end)}\n`;
    }
    if (!text) return undefined;
  } else {
    // Drop every @media block: what is left applies at every size.
    text = css.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  }
  const rule = /(^|[}\s;])(:root)\s*\{([^{}]*)\}/g;
  let value: string | undefined;
  for (let match = rule.exec(text); match; match = rule.exec(text)) {
    const found = /--toast-lift:\s*([^;]+);?/.exec(match[3])?.[1].trim();
    if (found) value = found;
  }
  return value;
}

describe('--toast-lift matches the toasts stack', () => {
  function stackClasses() {
    render(
      <ToastProvider>
        <p>page</p>
      </ToastProvider>,
    );
    return findToastStack()!.className.split(/\s+/);
  }

  it("below lg: the same distance as the stack's `bottom`", () => {
    const bottom = stackClasses().find((c) => c.startsWith('bottom-['));
    expect(bottom).toBeDefined();
    expect(squash(liftIn(null) ?? '')).toBe(bottom!.slice('bottom-['.length, -1));
  });

  it("from lg (64rem, Tailwind's lg): the same distance as the stack's `lg:bottom`", () => {
    const bottom = stackClasses().find((c) => c.startsWith('lg:bottom-['));
    expect(bottom).toBeDefined();
    expect(squash(liftIn('(width >= 64rem)') ?? '')).toBe(bottom!.slice('lg:bottom-['.length, -1));
  });

  it('the room is one value on <html>, so every page that pads by it gets the move too', () => {
    render(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    stackBox = { top: 700, height: 60 };
    act(() => {
      api.show({ id: 'a', message: 'One', duration: Infinity });
    });
    fireEvent(window, new Event('resize'));
    expect(document.documentElement.style.getPropertyValue(TOAST_SPACE)).toBe(ROOM(60));
  });
});
