import { type LucideIcon } from 'lucide-react';
import { createContext, type ReactNode } from 'react';

export type ToastTone = 'neutral' | 'success' | 'danger';

export interface ToastAction {
  label: string;
  onClick: () => void;
  /**
   * After `onClick`, move keyboard focus off the toast (which then closes) as Dismiss does: back
   * to where it came from, else the sheet the toast is in, else the page heading. Only when focus
   * is still on the toast (or on <body>). For an action that does not move focus itself, such as
   * Reload, and for Undo on the booking toast, which follows the student to other pages (on Book a
   * court its undo then moves focus on to the freed court). Leave it off when the owner moves focus
   * (Undo on ID checks).
   */
  returnFocus?: boolean;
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
