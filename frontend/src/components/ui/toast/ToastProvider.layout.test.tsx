import { fireEvent, render, screen } from '@testing-library/react';
import { House } from 'lucide-react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { BottomTabs } from '@/layouts/components/BottomTabs';
import { ToastProvider } from './ToastProvider';
import { useToast } from './useToast';

// CSS imports are empty under Vitest (`css: false`), so the stylesheet is read from disk.
// @ts-expect-error -- `node:fs` has no types in the app tsconfig
const { readFileSync } = (await import('node:fs')) as {
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const css = readFileSync(`${cwd}/src/styles/index.css`, 'utf8');

function Probe({ message = 'A new version of the app is ready.' }: { message?: string }) {
  const toast = useToast();
  return (
    <button
      type="button"
      onClick={() =>
        toast.show({
          message,
          duration: Infinity,
          action: { label: 'Reload', onClick: () => undefined },
        })
      }
    >
      Show
    </button>
  );
}

function showToast() {
  render(
    <ToastProvider>
      <Probe />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show' }));
  const card = screen.getByText('A new version of the app is ready.').parentElement!;
  // card → polite region → fixed container
  const region = card.parentElement!.parentElement!;
  return { card, region };
}

/*
 * Raters (22 Dec 2026): on sign-in, privacy and 404, which have no bottom tabs, the toast still
 * sat 64px + 12px up, over the footer and the University-account hint. It now sits 12px above the
 * bottom edge, and above the tabs only on pages that show them.
 */
describe('toast placement', () => {
  it('sits on the bottom edge by default and lifts only by --toast-offset (0 without tabs)', () => {
    const { region } = showToast();
    expect(region.className).toContain('var(--toast-offset,0px)');
    expect(region.className).not.toContain('var(--spacing-tabbar)');
    // Desktop: 24px from the bottom, plus any offset a page sets for its own bar.
    expect(region.className).toMatch(
      /lg:bottom-(6|\[calc\(var\(--toast-offset-lg,0px\)\+1\.5rem\)\])(\s|$)/,
    );
  });

  it('the page sets --toast-offset to the tab bar height only while bottom tabs are on it', () => {
    expect(css).toMatch(
      /:root:has\(\[data-bottom-tabs\]\)\s*\{\s*--toast-offset:\s*var\(--spacing-tabbar\);?\s*\}/,
    );
  });

  it('bottom tabs mark themselves for that rule', () => {
    render(
      <MemoryRouter>
        <BottomTabs tabs={[{ to: '/book', label: 'Book', icon: House }]} />
      </MemoryRouter>,
    );
    expect(screen.getByRole('navigation', { name: 'Main' })).toHaveAttribute('data-bottom-tabs');
  });
});

/*
 * At 150% text on a 320-375px phone the 44px close button and "Reload" left the message about
 * 65px, one word per line, and the card covered half the screen. The buttons now wrap under the
 * message instead of squeezing it.
 */
describe('toast at large text sizes', () => {
  it('lets the buttons wrap below the message, which keeps a readable minimum width', () => {
    const { card } = showToast();
    expect(card.className).toContain('flex-wrap');
    const message = screen.getByText('A new version of the app is ready.');
    expect(message.className).toMatch(/min-w-\[min\(100%,\d+(\.\d+)?rem\)\]/);
    const reload = screen.getByRole('button', { name: 'Reload' });
    const close = screen.getByRole('button', { name: 'Dismiss message' });
    // Reload and close stay together (one group), pushed to the end of the line they land on.
    expect(reload.parentElement).toBe(close.parentElement);
    expect(reload.parentElement).toHaveClass('ms-auto', 'shrink-0');
  });
});
