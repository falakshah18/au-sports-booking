import { X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { ToastContext, type ToastApi, type ToastOptions } from './toastContext';

interface ToastItem extends ToastOptions {
  id: string;
}

const MAX_TOASTS = 3;
let toastCounter = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const show = useCallback((options: ToastOptions) => {
    toastCounter += 1;
    const id = options.id ?? `toast-${toastCounter}`;
    setToasts((current) =>
      [...current.filter((toast) => toast.id !== id), { ...options, id }].slice(-MAX_TOASTS),
    );
    return id;
  }, []);

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  const errors = toasts.filter((toast) => toast.tone === 'danger');
  const others = toasts.filter((toast) => toast.tone !== 'danger');
  const region = 'flex w-full flex-col items-center gap-2';

  return (
    <ToastContext value={api}>
      {children}
      <div
        className={cn(
          'pointer-events-none fixed inset-x-0 z-[60] flex flex-col items-center px-4',
          // Sits above the mobile bottom tabs; lower on desktop.
          'bottom-[calc(var(--spacing-tabbar)+0.75rem+env(safe-area-inset-bottom))] lg:bottom-6',
        )}
      >
        {/* Both live regions are always in the page, so the first message is announced too:
            errors interrupt (assertive), everything else waits its turn (polite). WCAG 4.1.3. */}
        <div aria-live="assertive" aria-relevant="additions" className={region}>
          {errors.map((toast) => (
            <Toast key={toast.id} toast={toast} onDismiss={dismiss} />
          ))}
        </div>
        <div
          aria-live="polite"
          aria-relevant="additions"
          className={cn(region, errors.length > 0 && others.length > 0 && 'mt-2')}
        >
          {others.map((toast) => (
            <Toast key={toast.id} toast={toast} onDismiss={dismiss} />
          ))}
        </div>
      </div>
    </ToastContext>
  );
}

function Toast({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: string) => void }) {
  const { id, message, icon: Icon, tone = 'neutral', action, duration } = toast;
  // An error stays until it is dismissed, so it can be read at any pace (WCAG 2.2.1); a newer
  // toast pushes the oldest out after three.
  const total = duration ?? (tone === 'danger' ? Infinity : action ? 8000 : 5000);
  const [paused, setPaused] = useState(false);
  const remaining = useRef(total);
  const startedAt = useRef(0);

  useEffect(() => {
    if (paused || !Number.isFinite(total)) return;
    startedAt.current = Date.now();
    const timer = window.setTimeout(() => onDismiss(id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current -= Date.now() - startedAt.current;
    };
  }, [paused, total, id, onDismiss]);

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className={cn(
        'pointer-events-auto flex w-full max-w-md animate-sheet-up items-center gap-3 rounded-xl py-2 pr-2 pl-4 text-white shadow-lg',
        tone === 'danger' ? 'bg-danger' : tone === 'success' ? 'bg-green' : 'bg-ink',
      )}
    >
      {Icon && <Icon aria-hidden="true" size={20} strokeWidth={2} className="shrink-0" />}
      <div className="min-w-0 flex-1 py-1.5 text-[0.9375rem]">{message}</div>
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
  );
}
