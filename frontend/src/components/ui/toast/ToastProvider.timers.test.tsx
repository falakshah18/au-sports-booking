import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToastApi } from './toastContext';
import { registerToastHost } from './toastHost';
import { ToastProvider } from './ToastProvider';
import { useToast } from './useToast';

/*
 * Review of PR #354 (L2, 23 Dec 2026): the provider keeps each toast's time left in a map, so a
 * toast that moves into or out of a sheet keeps its countdown. Entries of toasts that were gone
 * (pushed out by the three-toast limit, dismissed, timed out) stayed in the map for the whole
 * visit. Every test ids its toasts "tl-…" so the map can be found without a test-only export.
 */

const PREFIX = 'tl-';
let api: ToastApi;

function Grab() {
  const toast = useToast();
  useEffect(() => {
    api = toast;
  }, [toast]);
  return null;
}

function renderProvider() {
  return render(
    <ToastProvider>
      <Grab />
    </ToastProvider>,
  );
}

/**
 * Every Map that a "tl-" toast id is written into with a number: the provider's time-left map
 * (React's own key maps hold fibers, not numbers).
 */
function watchTimeLeftMaps() {
  const maps = new Set<Map<unknown, unknown>>();
  type MapSet = (
    this: Map<unknown, unknown>,
    key: unknown,
    value: unknown,
  ) => Map<unknown, unknown>;
  const realSet = Object.getOwnPropertyDescriptor(Map.prototype, 'set')!.value as MapSet;
  vi.spyOn(Map.prototype, 'set').mockImplementation(function (
    this: Map<unknown, unknown>,
    key: unknown,
    value: unknown,
  ) {
    if (typeof key === 'string' && key.startsWith(PREFIX) && typeof value === 'number') {
      maps.add(this);
    }
    return realSet.call(this, key, value);
  });
  /** The toast ids those maps hold now. */
  return () =>
    [...maps].flatMap((map) =>
      [...map.keys()].filter((key): key is string => typeof key === 'string'),
    );
}

function show(n: number, duration?: number) {
  act(() => {
    api.show({ id: `${PREFIX}${n}`, message: `Message ${n}`, duration });
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ToastProvider: no timer or time left outlives its toast', () => {
  it('a toast pushed out by the limit of three leaves no timer and no entry behind', () => {
    const idsInMap = watchTimeLeftMaps();
    renderProvider();

    for (let n = 1; n <= 5; n += 1) show(n);

    // Only the newest three are on screen, each with its own countdown.
    expect(screen.queryByText('Message 1')).not.toBeInTheDocument();
    expect(screen.queryByText('Message 2')).not.toBeInTheDocument();
    expect(screen.getByText('Message 5')).toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(3);
    expect(idsInMap()).not.toContain(`${PREFIX}1`);
    expect(idsInMap()).not.toContain(`${PREFIX}2`);
  });

  it('many toasts in one visit keep the map to the ones on screen', () => {
    const idsInMap = watchTimeLeftMaps();
    renderProvider();

    for (let n = 1; n <= 40; n += 1) show(n);

    expect(vi.getTimerCount()).toBe(3);
    expect(new Set(idsInMap())).toEqual(new Set());
    // Pausing one (hover) saves its time left: that live entry is the only kind kept.
    fireEvent.mouseEnter(screen.getByText('Message 40'));
    expect(idsInMap()).toEqual([`${PREFIX}40`]);
  });

  it('a paused toast (its time saved) that is then pushed out leaves no entry behind', () => {
    const idsInMap = watchTimeLeftMaps();
    renderProvider();
    show(1);
    fireEvent.mouseEnter(screen.getByText('Message 1'));
    expect(idsInMap()).toEqual([`${PREFIX}1`]);

    for (let n = 2; n <= 4; n += 1) show(n);

    expect(screen.queryByText('Message 1')).not.toBeInTheDocument();
    expect(idsInMap()).toEqual([]);
    expect(vi.getTimerCount()).toBe(3);
  });

  it('a toast dismissed with its button, or by its timer, leaves no entry behind', () => {
    const idsInMap = watchTimeLeftMaps();
    renderProvider();

    show(1);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    });
    expect(screen.queryByText('Message 1')).not.toBeInTheDocument();
    expect(idsInMap()).toEqual([]);

    show(2);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.queryByText('Message 2')).not.toBeInTheDocument();
    expect(idsInMap()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a toast that moves into a sheet and back keeps its countdown (the map still works)', () => {
    renderProvider();
    show(1); // 5 seconds
    act(() => {
      vi.advanceTimersByTime(3000);
    });

    const slot = document.createElement('div');
    document.body.append(slot);
    let unregister = () => {};
    act(() => {
      unregister = registerToastHost(slot);
    });
    expect(slot).toHaveTextContent('Message 1');
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    act(() => unregister());
    expect(slot).not.toHaveTextContent('Message 1');
    expect(screen.getByText('Message 1')).toBeInTheDocument();

    // 4 of its 5 seconds are gone: it closes 1 second later, not 5.
    act(() => {
      vi.advanceTimersByTime(999);
    });
    expect(screen.getByText('Message 1')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('Message 1')).not.toBeInTheDocument();
    slot.remove();
  });

  it('showing an id again starts its countdown over, even after it was pushed out', () => {
    renderProvider();
    show(1);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    for (let n = 2; n <= 4; n += 1) show(n); // pushes tl-1 out
    expect(screen.queryByText('Message 1')).not.toBeInTheDocument();

    show(1);
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByText('Message 1')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText('Message 1')).not.toBeInTheDocument();
  });

  it('an error toast (no timer) pushed out leaves nothing behind either', () => {
    const idsInMap = watchTimeLeftMaps();
    renderProvider();
    act(() => {
      api.show({ id: `${PREFIX}err`, message: 'Boom', tone: 'danger' });
    });
    for (let n = 1; n <= 3; n += 1) show(n);
    expect(screen.queryByText('Boom')).not.toBeInTheDocument();
    expect(idsInMap()).not.toContain(`${PREFIX}err`);
    expect(vi.getTimerCount()).toBe(3);
  });
});
