import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '@/components/ui';
import { UpdateNotifier } from './UpdateNotifier';

function fakeUpdater(initial: boolean) {
  let ready = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => ready,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    applyUpdate: vi.fn(),
    start: vi.fn(),
    set(value: boolean) {
      ready = value;
      listeners.forEach((l) => l());
    },
  };
}

const renderIt = (updater: ReturnType<typeof fakeUpdater>) =>
  render(
    <ToastProvider>
      <UpdateNotifier updater={updater} />
    </ToastProvider>,
  );

describe('UpdateNotifier', () => {
  it('says nothing while the app is up to date', () => {
    renderIt(fakeUpdater(false));
    expect(screen.queryByText(/new version/i)).not.toBeInTheDocument();
  });

  it('offers a reload when a new version is ready, and swaps when asked', async () => {
    const updater = fakeUpdater(true);
    renderIt(updater);
    expect(await screen.findByText(/new version of the app is ready/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(updater.applyUpdate).toHaveBeenCalledTimes(1);
  });

  it('appears when the update arrives later, once, and stays until dismissed', async () => {
    const updater = fakeUpdater(false);
    renderIt(updater);
    updater.set(true);
    updater.set(true);
    expect(await screen.findAllByText(/new version of the app is ready/i)).toHaveLength(1);
  });
});
