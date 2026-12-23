import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useSingleFlight } from './useSingleFlight';

function Remover({ write }: { write: () => Promise<void> }) {
  const remove = useMutation({ mutationFn: write });
  const flight = useSingleFlight(remove.isPending);
  return (
    <>
      <button
        type="button"
        onClick={() => flight.run((done) => remove.mutate(undefined, { onSettled: done }))}
      >
        Remove
      </button>
      <button type="button" onClick={() => remove.reset()}>
        Reset
      </button>
      <p>{remove.status}</p>
    </>
  );
}

function renderRemover(write: () => Promise<void>) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Remover write={write} />
    </QueryClientProvider>,
  );
}

describe('useSingleFlight', () => {
  it('a triple tap before isPending arrives sends one write', async () => {
    const write = vi.fn(() => Promise.resolve());
    renderRemover(write);
    const button = screen.getByRole('button', { name: 'Remove' });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByText('success');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('runs again once the write settled (success or error)', async () => {
    const write = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue();
    renderRemover(write);
    const button = screen.getByRole('button', { name: 'Remove' });
    fireEvent.click(button);
    await screen.findByText('error');
    fireEvent.click(button);
    await screen.findByText('success');
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('a reset in the middle of a write does not leave the guard stuck', async () => {
    let finish: () => void = () => {};
    const write = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderRemover(write);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await screen.findByText('pending');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await screen.findByText('idle');
    finish();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  });

  it('a start that throws releases the guard', () => {
    function Thrower() {
      const flight = useSingleFlight(false);
      return (
        <button
          type="button"
          onClick={() => {
            try {
              flight.run(() => {
                throw new Error('boom');
              });
            } catch {
              // expected
            }
            flight.run(() => {
              document.title = 'ran again';
            });
          }}
        >
          Go
        </button>
      );
    }
    render(<Thrower />);
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(document.title).toBe('ran again');
  });
});
