import { useSyncExternalStore } from 'react';

/**
 * Where toasts go while a sheet is open (raters, 22 Dec 2026). A toast is fixed at the bottom of
 * the screen, and the "Booked. Undo" toast (then 3 minutes, now 10 seconds) drew over the Invite
 * sheet's "Save image" and "Copy message" and the cancel panel's buttons, outside the sheet's focus
 * trap. Every open Sheet registers a slot just above its footer; the ToastProvider renders its
 * toasts in the top-most slot, inside the dialog, so a toast never covers a sheet's actions and Tab
 * can reach it. Every open slot keeps its own live regions, also under another sheet, so a toast
 * shown as the top sheet closes lands in regions that were already in the page (review of #354,
 * shared-r2-1).
 */
let hosts: readonly HTMLElement[] = [];
const NONE: readonly HTMLElement[] = [];
const listeners = new Set<() => void>();
// A stable React key per slot, so a slot's portal (and its live regions) is never rebuilt.
const keys = new WeakMap<HTMLElement, string>();
let slotCount = 0;

/**
 * How long a slot's live regions are in the page before a toast is added to them. Text added in
 * the same frame a live region arrives is not reliably read out, so a toast shown the moment a
 * sheet opens (or replaces another) waits this long, then appears and is read out.
 */
export const REGION_READY_MS = 100;

function notify() {
  for (const listener of listeners) listener();
}

/** A sheet's toast slot; returns the function that removes it. The last one added is on top. */
export function registerToastHost(element: HTMLElement): () => void {
  if (!keys.has(element)) {
    slotCount += 1;
    keys.set(element, `toast-slot-${slotCount}`);
  }
  hosts = [...hosts, element];
  notify();
  return () => {
    const index = hosts.lastIndexOf(element);
    if (index !== -1) hosts = hosts.filter((_, i) => i !== index);
    notify();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The React key of a registered slot's portal. */
export function slotKey(element: HTMLElement): string | undefined {
  return keys.get(element);
}

/** Every open sheet's toast slot, the top-most last; empty when no sheet is open. */
export function useToastHosts(): readonly HTMLElement[] {
  return useSyncExternalStore(
    subscribe,
    () => hosts,
    () => NONE,
  );
}
