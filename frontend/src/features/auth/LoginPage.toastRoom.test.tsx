import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderRoutes } from '@/test/utils';
import LoginPage from './LoginPage';

/*
 * The room the desktop sign-in page keeps under a toast (F-10), QA 25 Dec 2026 round 2:
 * - f-1: on a touch screen at lg (an iPad in landscape, 1180 x 820) the footer's touch padding
 *   (`pointer-coarse:pb-…`, later in the stylesheet) overrode the lg room, so the toast sat over
 *   Terms and Privacy. The touch padding is now for phones and tablets only (below lg), and the lg
 *   room keeps the safe area.
 * - f-5: the room grew the footer, and the column above it is centred, so the Google button jumped
 *   about 32 px when a toast came or went. A spacer at the top of the same flex column now grows by
 *   the same extra amount, so the button stays put; short of space it and the room give alike, and
 *   the column scrolls by the rest instead of the button moving.
 * Round 3 (26 Dec 2026):
 * - classic scrollbars (Chrome and Edge on Windows): the room made the column scroll on a short
 *   window, the scrollbar took 15 px of its width and Google drew its button again. The column now
 *   keeps the scrollbar's gutter at lg, so its width never changes;
 * - a column scrolled while a toast was up was pulled back when the toast went (the page got
 *   shorter under it), so the button jumped under the pointer. A 1 px marker at the bottom of what
 *   is on screen now keeps the column at least that tall until the reader scrolls back up;
 * - 1024 x 600 with "Install the app" showing scrolled by 16 px: the space above the logo now
 *   shrinks on windows that short.
 * jsdom has no layout: e2e/layout-toast-room.spec.ts measures both in Chromium and WebKit.
 */
vi.mock('@/lib/env', () => ({
  env: {
    apiBaseUrl: '/api/v1',
    useMocks: false,
    authMocked: false,
    googleClientId: '',
    devLogin: false,
    isDev: true,
  },
}));

/** The extra room a toast asks for beyond the footer's usual bottom padding. */
const EXTRA = 'max(0px,calc(var(--toast-space,0px)_-_max(2rem,env(safe-area-inset-bottom))))';

function renderLogin() {
  renderRoutes([{ path: '/login', element: <LoginPage /> }], { initialPath: '/login' });
  const footer = screen.getByRole('contentinfo');
  const block = footer.parentElement!;
  const column = screen.getByRole('heading', { level: 1 }).parentElement!;
  return { footer, block, column, classes: (el: Element) => el.className.split(/\s+/) };
}

describe('the desktop sign-in page under a toast', () => {
  it("f-1: the footer's touch padding applies only below lg, and the lg padding keeps the safe area", () => {
    const { footer, classes } = renderLogin();
    const own = classes(footer);
    expect(own).toContain('lg:pb-[max(2rem,env(safe-area-inset-bottom))]');
    // No unprefixed touch padding: at lg it came later in the stylesheet and won.
    expect(own.filter((c) => /^pointer-coarse:pb-/.test(c))).toEqual([]);
    expect(own).toContain('max-lg:pointer-coarse:pb-[max(0.25rem,env(safe-area-inset-bottom))]');
  });

  it('f-1: the room under the footer is the extra a toast needs, touch screen or not', () => {
    const { footer, block, classes } = renderLogin();
    const room = block.querySelector(':scope > [data-toast-room]')!;
    expect(room).not.toBeNull();
    expect(room).toHaveAttribute('aria-hidden', 'true');
    // Drawn after the footer (flex order), while the footer stays the column's last element.
    expect(classes(room)).toContain('lg:order-last');
    expect(block.lastElementChild).toBe(footer);
    // Footer padding (2rem or the safe area) + this = the toast's room (--toast-space).
    expect(classes(room)).toEqual(
      expect.arrayContaining(['hidden', 'lg:block', `lg:basis-[${EXTRA}]`]),
    );
    // No touch-screen variant anywhere near it.
    expect(room.className).not.toMatch(/pointer-coarse/);
  });

  it('f-5: a top spacer grows by the same extra, so the column stays where it was', () => {
    const { footer, block, column, classes } = renderLogin();
    const children = Array.from(block.children);
    const top = children[children.indexOf(column) - 1];
    const under = children[children.indexOf(column) + 1];
    expect(top).toHaveAttribute('aria-hidden', 'true');
    // (free - 2 x extra) / 2 + extra = free / 2: the column's top without a toast.
    expect(classes(top)).toEqual(
      expect.arrayContaining(['hidden', 'lg:block', 'lg:grow', `lg:basis-[${EXTRA}]`]),
    );
    expect(under).toHaveAttribute('aria-hidden', 'true');
    expect(classes(under)).toEqual(
      expect.arrayContaining(['hidden', 'lg:block', 'lg:grow', 'lg:basis-0']),
    );
    // The footer ends the column (the room under it is drawn there by flex order).
    expect(block.lastElementChild).toBe(footer);
    // The spacers do the centring: beside a growing spacer the column's auto margins (if any) get
    // no space, so they change nothing.
  });

  it('f-5: short of space, the top spacer and the room give alike and the rest scrolls', () => {
    const { footer, block, column, classes } = renderLogin();
    const children = Array.from(block.children);
    const top = children[children.indexOf(column) - 1];
    const room = block.querySelector(':scope > [data-toast-room]')!;
    // Both shrink (no shrink-0) from the same base size, so each gives half of what is short:
    // the top spacer ends at free / 2 (the column stays). The column and the footer cannot shrink
    // below their content (min-height: auto), so the spacers give it all.
    for (const spacer of [top, room]) expect(classes(spacer)).not.toContain('lg:shrink-0');
    for (const box of [column, footer]) expect(classes(box)).not.toContain('lg:min-h-0');
    // The room may shrink below its content (min-h-0); its inner box keeps the full room and
    // spills out, so the column scrolls by the rest and the footer still ends above the toast.
    expect(classes(room)).toContain('lg:min-h-0');
    expect(room.firstElementChild).not.toBeNull();
    expect(room.firstElementChild!.className.split(/\s+/)).toContain(`lg:h-[${EXTRA}]`);
    // The block is as tall as the screen gives it, never as tall as its spacers' base sizes.
    expect(classes(block)).toEqual(expect.arrayContaining(['lg:flex-1', 'lg:min-h-0']));
    // A footer link focused under a toast is scrolled clear of it.
    expect(screen.getByRole('main')).toHaveClass('lg:scroll-pb-[var(--toast-space,0px)]');
  });

  it('phones and tablets keep their own room: the spacer at the end of the page', () => {
    renderLogin();
    const end = document.querySelector('[data-install-card-spacer]')!;
    expect(end.className).toContain(
      'h-[max(var(--install-card-space,0px),var(--toast-space,0px))]',
    );
    expect(end).toHaveClass('lg:hidden');
  });
});

describe('the desktop sign-in column, round 3', () => {
  it('keeps the scrollbar gutter from lg, so a scrollbar coming or going never narrows it', () => {
    renderLogin();
    expect(screen.getByRole('main')).toHaveClass('lg:[scrollbar-gutter:stable]');
  });

  it('is never pulled back as what is under the screen gets shorter: a marker holds the end', () => {
    renderLogin();
    const main = screen.getByRole('main');
    const keeper = main.querySelector<HTMLElement>(':scope > [data-scroll-keeper]');
    expect(keeper).not.toBeNull();
    expect(keeper).toHaveAttribute('aria-hidden', 'true');
    // Out of the flow (it moves nothing), drawn only where the column scrolls (lg).
    expect(keeper).toHaveClass('absolute', 'hidden', 'lg:block', 'invisible', 'h-px');
    // jsdom has no layout: give the column a size and a scroll position, then scroll.
    Object.defineProperty(main, 'clientHeight', { configurable: true, value: 600 });
    main.scrollTop = 42;
    fireEvent.scroll(main);
    // Its bottom at the bottom of what is on screen: the column stays at least that tall.
    expect(keeper!.style.top).toBe('641px');
    main.scrollTop = 0;
    fireEvent.scroll(main);
    expect(keeper!.style.top).toBe('599px');
    Object.defineProperty(main, 'clientHeight', { configurable: true, value: 700 });
    fireEvent(window, new Event('resize'));
    expect(keeper!.style.top).toBe('699px');
  });

  it('1024 x 600 and shorter: less space above the logo, so the card and the footer fit', () => {
    renderLogin();
    const main = screen.getByRole('main');
    // 40 px from 624 px tall, 16 px at 600 px and shorter (36.5rem = 584 px).
    expect(main).toHaveClass('lg:pt-[clamp(1rem,calc(100dvh_-_36.5rem),2.5rem)]');
    expect(main).not.toHaveClass('lg:pt-10');
  });
});
