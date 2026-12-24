import { X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import {
  ToastContext,
  ToastsShowingContext,
  type ToastApi,
  type ToastOptions,
} from './toastContext';
import { REGION_READY_MS, slotKey, useToastHosts } from './toastHost';

interface ToastItem extends ToastOptions {
  id: string;
}

/**
 * Where a toast was read out: the sheet slot it was first shown in, or the page (null); 'moved'
 * once a sheet opening or closing has moved it from there.
 */
type Placement = HTMLElement | null | 'moved';

const MAX_TOASTS = 3;
let toastCounter = 0;

/**
 * Is `home` (a sheet's slot, or the page: null) under an open modal dialog it is not inside? Then
 * a screen reader does not read its live regions: a sheet opened in the same update covers them.
 */
function coveredByDialog(home: HTMLElement | null): boolean {
  const dialogs = document.querySelectorAll('[aria-modal="true"]');
  const top = dialogs[dialogs.length - 1];
  return top !== undefined && (home === null || !top.contains(home));
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  // Time left per toast, kept here so a toast that moves into or out of a sheet (and so mounts
  // again) keeps its countdown instead of starting over.
  const [timeLeft] = useState(() => new Map<string, number>());
  // Every open sheet's slot above its footer (Sheet.tsx), top-most last. Each keeps its live
  // regions, also under another sheet (review of #354, shared-r2-1); toasts go in the top one.
  const slots = useToastHosts();
  const host = slots[slots.length - 1] ?? null;
  // Slots whose live regions have been in the page for REGION_READY_MS: text added to a region in
  // the frame it arrived is not reliably read out. The page's own regions are always ready.
  const [readySlots] = useState(() => new WeakSet<HTMLElement>());
  const [, setReadyCount] = useState(0);
  const hostReady = host === null || readySlots.has(host);
  // A toast is read out when it is added to a live region that is already in the page. It sits in
  // the live regions of the place it was read out in, and beside them (not read out again) once
  // a sheet opening or closing moves it (review of #354, shared-1). Noted after each commit
  // (below); a note never changes what is on screen by itself, so it needs no render.
  const [placed] = useState(() => new Map<string, Placement>());

  const dismiss = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const show = useCallback(
    (options: ToastOptions) => {
      toastCounter += 1;
      const id = options.id ?? `toast-${toastCounter}`;
      timeLeft.delete(id);
      // A message shown again (same id) is read out again, wherever the old one had moved.
      placed.delete(id);
      setToasts((current) =>
        [...current.filter((toast) => toast.id !== id), { ...options, id }].slice(-MAX_TOASTS),
      );
      return id;
    },
    [timeLeft, placed],
  );

  // Forget the time left of every toast that is gone: pushed out by the limit, dismissed or
  // timed out. A toast saves its time when it unmounts (its effect cleanup), which React runs
  // before this effect in the same commit, so nothing outlives its toast (review of #354, L2).
  useEffect(() => {
    const showing = new Set(toasts.map((toast) => toast.id));
    for (const id of timeLeft.keys()) {
      if (!showing.has(id)) timeLeft.delete(id);
    }
  }, [toasts, timeLeft]);

  // A new sheet's regions become ready a moment after they arrive; a toast held for it shows then.
  useLayoutEffect(() => {
    const timers = slots
      .filter((slot) => !readySlots.has(slot))
      .map((slot) =>
        window.setTimeout(() => {
          readySlots.add(slot);
          setReadyCount((count) => count + 1);
        }, REGION_READY_MS),
      );
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [slots, readySlots]);

  // After each change, note where each toast now sits. A sheet that closed in this same update
  // (a toast shown and the sheet closed in one handler, as CancelSpotSheet, BookPage and
  // CancelBookingSheet do) has already taken its slot out of the page: nothing in it was read out,
  // so nothing is noted, and the next render puts the new toast in the live regions of the page or
  // of the sheet underneath, which were already in the page. Nor is anything noted while another
  // dialog covers the regions (a sheet opened in this same update): the toast then waits for that
  // sheet's regions to be ready.
  useLayoutEffect(() => {
    if (host && !host.isConnected) return;
    const heard = hostReady && !coveredByDialog(host);
    const showing = new Set(toasts.map((toast) => toast.id));
    for (const id of placed.keys()) {
      if (!showing.has(id)) placed.delete(id);
    }
    for (const id of showing) {
      const where = placed.get(id);
      if (where === undefined) {
        if (heard) placed.set(id, host);
      } else if (where !== host) {
        placed.set(id, 'moved');
      }
    }
  }, [toasts, host, hostReady, placed]);

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  const showing = {
    moved: [] as ToastItem[],
    errors: [] as ToastItem[],
    others: [] as ToastItem[],
  };
  for (const toast of toasts) {
    const where = placed.get(toast.id);
    if (where === host || (where === undefined && hostReady)) {
      // Not read out yet, or read out here: in the live regions.
      (toast.tone === 'danger' ? showing.errors : showing.others).push(toast);
    } else if (where !== undefined) {
      // Read out elsewhere; a sheet opening or closing moved it here.
      showing.moved.push(toast);
    }
    // Else it waits (REGION_READY_MS) for the regions of the sheet that just opened.
  }
  showing.moved = [
    ...showing.moved.filter((toast) => toast.tone === 'danger'),
    ...showing.moved.filter((toast) => toast.tone !== 'danger'),
  ];
  const none = { moved: [], errors: [], others: [] };
  const region = 'flex w-full flex-col items-center gap-2';
  const card = (toast: ToastItem) => (
    <Toast key={toast.id} toast={toast} onDismiss={dismiss} timeLeft={timeLeft} />
  );
  const stack = ({ moved, errors, others }: typeof showing) => (
    <>
      {/* Read out already; a sheet opening or closing moved them here. */}
      <div className={region}>{moved.map(card)}</div>
      {/* Both live regions are always in the page, so the first message is announced too:
          errors interrupt (assertive), everything else waits its turn (polite). WCAG 4.1.3. */}
      <div
        aria-live="assertive"
        aria-relevant="additions"
        className={cn(region, moved.length > 0 && errors.length > 0 && 'mt-2')}
      >
        {errors.map(card)}
      </div>
      <div
        aria-live="polite"
        aria-relevant="additions"
        className={cn(region, moved.length + errors.length > 0 && others.length > 0 && 'mt-2')}
      >
        {others.map(card)}
      </div>
    </>
  );

  return (
    <ToastContext value={api}>
      <ToastsShowingContext value={toasts.length > 0}>{children}</ToastsShowingContext>
      {/* Always in the page, also while a sheet is open (then empty), so its live regions are
          never new when a toast lands in them as a sheet closes (review of #354, shared-1). */}
      <div
        className={cn(
          'pointer-events-none fixed inset-x-0 z-[60] flex flex-col items-center px-4',
          // Above the mobile bottom tabs on pages that have them (index.css sets --toast-offset),
          // else on the bottom edge (sign-in, privacy, 404); lower on desktop. Both rise above a
          // sticky decision bar (ID checks' Approve / Reject) while one is on the page.
          'bottom-[calc(var(--toast-offset,0px)+0.75rem+env(safe-area-inset-bottom))] lg:bottom-[calc(var(--toast-offset-lg,0px)+1.5rem)]',
        )}
      >
        {stack(host ? none : showing)}
      </div>
      {slots.map((slot) =>
        // A sheet is open: the toasts sit inside the top one, just above its buttons, so they never
        // cover them and are inside its focus trap (raters, 22 Dec 2026). The sheets under it keep
        // their (empty) live regions in the page.
        createPortal(
          <div className="flex flex-col items-center px-5 pt-2 md:px-6">
            {stack(slot === host ? showing : none)}
          </div>,
          slot,
          slotKey(slot),
        ),
      )}
    </ToastContext>
  );
}

/**
 * Where keyboard focus goes when a toast's own "Dismiss message" button removes it (review of #354,
 * round 3): back to the control it came from, if that is still on screen and, for a toast in a
 * sheet, in that sheet; else the sheet; else the page heading. Never <body>, never behind a sheet.
 */
function focusAfterDismiss(card: HTMLElement, cameFrom: HTMLElement | null) {
  const dialog = card.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]');
  const tryFocus = (target: HTMLElement | null | undefined) => {
    if (!target?.isConnected || card.contains(target)) return false;
    if (dialog && !dialog.contains(target)) return false;
    target.focus({ preventScroll: true });
    return document.activeElement === target;
  };
  if (tryFocus(cameFrom) || tryFocus(dialog)) return;
  const heading =
    document.querySelector<HTMLElement>('main h1') ?? document.querySelector<HTMLElement>('main');
  if (heading && !heading.hasAttribute('tabindex')) heading.tabIndex = -1;
  tryFocus(heading);
}

function Toast({
  toast,
  onDismiss,
  timeLeft,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
  timeLeft: Map<string, number>;
}) {
  const { id, message, icon: Icon, tone = 'neutral', action, duration } = toast;
  // An error stays until it is dismissed, so it can be read at any pace (WCAG 2.2.1); a newer
  // toast pushes the oldest out after three.
  const total = duration ?? (tone === 'danger' ? Infinity : action ? 8000 : 5000);
  const [paused, setPaused] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  // The control focus came from when it moved into this toast (Tab, or a screen reader).
  const cameFrom = useRef<HTMLElement | null>(null);

  /** Focus off this toast before it closes (Dismiss, or an action with `returnFocus`). */
  function returnFocus() {
    const card = cardRef.current;
    const active = document.activeElement;
    // Only when focus is on this toast (or already lost): a mouse click elsewhere keeps its focus.
    if (card && (card.contains(active) || !active || active === document.body)) {
      focusAfterDismiss(card, cameFrom.current);
    }
  }

  function close() {
    returnFocus();
    onDismiss(id);
  }

  useEffect(() => {
    if (paused || !Number.isFinite(total)) return;
    // Read when the countdown (re)starts, not while rendering: a toast that moves into or out of
    // a sheet mounts again, and the copy it replaces saves its time in its cleanup, which runs
    // after this toast renders but before this effect.
    const left = timeLeft.get(id) ?? total;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => onDismiss(id), left);
    return () => {
      window.clearTimeout(timer);
      timeLeft.set(id, left - (Date.now() - startedAt));
    };
  }, [paused, total, id, onDismiss, timeLeft]);

  return (
    <div
      ref={cardRef}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={(event) => {
        setPaused(true);
        const from = event.relatedTarget;
        if (from instanceof HTMLElement && !event.currentTarget.contains(from)) {
          cameFrom.current = from;
        }
      }}
      onBlur={() => setPaused(false)}
      className={cn(
        // flex-wrap: at large text the buttons go under the message instead of squeezing it.
        'pointer-events-auto flex w-full max-w-md animate-sheet-up flex-wrap items-center gap-x-3 rounded-xl py-2 pr-2 pl-4 text-white shadow-lg',
        tone === 'danger' ? 'bg-danger' : tone === 'success' ? 'bg-green' : 'bg-ink',
      )}
    >
      {Icon && <Icon aria-hidden="true" size={20} strokeWidth={2} className="shrink-0" />}
      <div className="min-w-[min(100%,10rem)] flex-1 py-1.5 text-[0.9375rem]">{message}</div>
      <div className="ms-auto flex shrink-0 items-center">
        {action && (
          <button
            type="button"
            onClick={() => {
              action.onClick();
              if (action.returnFocus) returnFocus();
              onDismiss(id);
            }}
            className="min-h-11 shrink-0 rounded-lg px-3 font-bold text-gold-tint underline-offset-2 hover:bg-white/10 hover:underline"
          >
            {action.label}
          </button>
        )}
        <button
          type="button"
          onClick={close}
          aria-label="Dismiss message"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-white/80 hover:bg-white/10 hover:text-white"
        >
          <X aria-hidden="true" size={18} strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}
