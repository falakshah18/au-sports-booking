import { use } from 'react';
import { ToastsShowingContext } from './toastContext';

/**
 * True while any toast is on screen. Other popups at the bottom of the screen (the install popup)
 * wait for it, so two never overlap. False outside a ToastProvider.
 */
export function useToastsShowing(): boolean {
  return use(ToastsShowingContext);
}
