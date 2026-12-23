import { type LucideIcon } from 'lucide-react';
import { createContext, type ReactNode } from 'react';

export type ToastTone = 'neutral' | 'success' | 'danger';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  message: ReactNode;
  icon?: LucideIcon;
  tone?: ToastTone;
  /** e.g. `{ label: 'Undo', onClick: undoCancel }` — the toast closes after the click. */
  action?: ToastAction;
  /**
   * Milliseconds before auto-dismiss (default 5000; 8000 with an action; errors stay until
   * dismissed). `Infinity` = stays.
   */
  duration?: number;
  /** Re-using an id replaces that toast instead of stacking a new one. */
  id?: string;
}

export interface ToastApi {
  /** Show a toast and return its id. */
  show: (options: ToastOptions) => string;
  dismiss: (id: string) => void;
}

export const ToastContext = createContext<ToastApi | null>(null);

/** Is any toast on screen? Its own context, so `useToast` callers do not re-render with it. */
export const ToastsShowingContext = createContext(false);
