import { use } from 'react';
import { ToastContext, type ToastApi } from './toastContext';

/**
 * Toasts for quick feedback and the Undo pattern:
 * `const toast = useToast(); toast.show({ message: 'Marked as no-show', icon: UserX,
 *   action: { label: 'Undo', onClick: undo }, duration: 8000 });`
 * The returned object is stable (safe in effect deps).
 */
export function useToast(): ToastApi {
  const api = use(ToastContext);
  if (!api) throw new Error('useToast must be used inside <ToastProvider>');
  return api;
}
