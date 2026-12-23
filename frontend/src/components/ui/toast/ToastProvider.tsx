import { X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/cn';
import {
  ToastContext,
  ToastsShowingContext,
  type ToastApi,
  type ToastOptions,
} from './toastContext';
import { useToastHost } from './toastHost';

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

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  // Time left per toast, kept here so a toast that moves into or out of a sheet (and so mounts
  // again) keeps its countdown instead of starting over.
  const [timeLeft] = useState(() => new Map<string, number>());
  // While a sheet is open, its slot above the footer (Sheet.tsx); otherwise null.
  const host = useToastHost();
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

  // After each change, note where each toast now sits. A sheet that closed in this same update
  // (a toast shown and the sheet closed in one handler, as CancelSpotSheet and BookPage do) has
  // already taken its slot out of the page: nothing in it was read out, so nothing is noted, and
  // the next render puts the new toast in the page's live regions, which never left the page.
  useLayoutEffect(() => {
    if (host && !host.isConnected) return;
    const showing = new Set(toasts.map((toast) => toast.id));
    for (const id of placed.keys()) {
      if (!showing.has(id)) placed.delete(id);
    }
    for (const id of showing) {
      const where = placed.get(id);
      placed.set(id, where === undefined || where === host ? host : 'moved');
    }
  }, [toasts, host, placed]);

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  const readOutHere = (toast: ToastItem) => {
    const where = placed.get(toast.id);
    return where === undefined || where === host;
  };
  const byTone = (items: ToastItem[]) => [
    ...items.filter((toast) => toast.tone === 'danger'),
    ...items.filter((toast) => toast.tone !== 'danger'),
  ];
  const showing = {
    moved: byTone(toasts.filter((toast) => !readOutHere(toast))),
    errors: toasts.filter((toast) => readOutHere(toast) && toast.tone === 'danger'),
    others: toasts.filter((toast) => readOutHere(toast) && toast.tone !== 'danger'),
  };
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
      {host &&
        // A sheet is open: the toasts sit inside it, just above its buttons, so they never cover
        // them and are inside its focus trap (raters, 22 Dec 2026).
        createPortal(
          <div className="flex flex-col items-center px-5 pt-2 md:px-6">{stack(showing)}</div>,
          host,
        )}
    </ToastContext>
  );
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
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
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
              onDismiss(id);
            }}
            className="min-h-11 shrink-0 rounded-lg px-3 font-bold text-gold-tint underline-offset-2 hover:bg-white/10 hover:underline"
          >
            {action.label}
          </button>
        )}
        <button
          type="button"
          onClick={() => onDismiss(id)}
          aria-label="Dismiss message"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-white/80 hover:bg-white/10 hover:text-white"
        >
          <X aria-hidden="true" size={18} strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}
