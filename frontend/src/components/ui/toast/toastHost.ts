import { useSyncExternalStore } from 'react';

/**
 * Where toasts go while a sheet is open (raters, 22 Dec 2026). A toast is fixed at the bottom of
 * the screen, and the "Booked. Undo" toast (then 3 minutes, now 10 seconds) drew over the Invite sheet's "Save image" and
 * "Copy message" and the cancel panel's buttons, outside the sheet's focus trap. Every open Sheet
 * registers a slot just above its footer; the ToastProvider renders its toasts in the top-most
 * slot, inside the dialog, so a toast never covers a sheet's actions and Tab can reach it.
 */
const hosts: HTMLElement[] = [];
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

/** A sheet's toast slot; returns the function that removes it. The last one added wins. */
export function registerToastHost(element: HTMLElement): () => void {
  hosts.push(element);
  notify();
  return () => {
    const index = hosts.lastIndexOf(element);
    if (index !== -1) hosts.splice(index, 1);
    notify();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function current(): HTMLElement | null {
  return hosts[hosts.length - 1] ?? null;
}

/** The top-most open sheet's toast slot, or null when no sheet is open. */
export function useToastHost(): HTMLElement | null {
  return useSyncExternalStore(subscribe, current, () => null);
}
