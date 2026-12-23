import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ToastProvider } from './ToastProvider';
import { useToast } from './useToast';
import { useToastsShowing } from './useToastsShowing';

function Probe() {
  const toast = useToast();
  const showing = useToastsShowing();
  return (
    <>
      <p>{showing ? 'showing' : 'clear'}</p>
      <button type="button" onClick={() => toast.show({ message: 'Saved', duration: Infinity })}>
        Show
      </button>
    </>
  );
}

/** Other bottom popups (the install popup) wait while a toast is on screen, so none overlap. */
describe('useToastsShowing', () => {
  it('is true while any toast is on screen, false again once it is dismissed', () => {
    render(
      <ToastProvider>
        <Probe />
      </ToastProvider>,
    );
    expect(screen.getByText('clear')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByText('showing')).toBeInTheDocument();
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss message' }));
    });
    expect(screen.getByText('clear')).toBeInTheDocument();
  });

  it('is false outside a ToastProvider (nothing can be showing)', () => {
    expect(renderHook(() => useToastsShowing()).result.current).toBe(false);
  });
});
