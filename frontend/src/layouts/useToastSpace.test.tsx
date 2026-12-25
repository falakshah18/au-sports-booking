import { act, render, screen } from '@testing-library/react';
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
 */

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
    expect(toastSpaceFor({ top: 776, height: 0 }, 800)).toBe(0);
  });

  it('from the top of the highest toast to the bottom of the screen, and a 12px gap', () => {
    expect(toastSpaceFor({ top: 720, height: 56 }, 800)).toBe(80 + 12);
    expect(toastSpaceFor({ top: 600.2, height: 176 }, 800)).toBe(212);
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
    expect(toastSpace()).toBe(`${80 + 12}px`);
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
    expect(toastSpace()).toBe(`${160 + 12}px`);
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
