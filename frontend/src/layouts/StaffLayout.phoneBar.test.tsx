import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '@/lib/api/queryKeys';
import type { StaffRole } from '@/lib/api/types';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import { STAFF_APPBAR_HEIGHT, StaffLayout } from './StaffLayout';

/*
 * QA 25 Dec 2026, round 2 (f-7, f-8): at 200% text on a 393 px phone the staff phone bar cut the
 * page title to one letter and an ellipsis (the 88 px home link, the gaps and the role tag left
 * about 70 px), and the bar, which now grows with the text, covered the top of History's sticky
 * column names, which still assumed a 56 px bar. Now the title wraps instead of being cut, moves
 * to a row of its own under the mark and the role tag when less than 8rem would be left for it,
 * and the bar publishes its real height (`--staff-appbar-height`) for what sticks under it.
 * jsdom has no layout: e2e/layout-staff-bar.spec.ts measures it in Chromium and WebKit.
 */

/** ResizeObservers made by the layout, so a test can report a new size. */
const observers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = [];
let barHeight = 56;

beforeEach(() => {
  observers.length = 0;
  barHeight = 56;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      entry: { callback: ResizeObserverCallback; targets: Element[] };
      constructor(callback: ResizeObserverCallback) {
        this.entry = { callback, targets: [] };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.targets.push(target);
      }
      unobserve() {}
      disconnect() {
        this.entry.targets = [];
      }
    },
  );
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.tagName === 'HEADER' && this.className.includes('lg:hidden')) {
      return new DOMRect(0, 0, 393, barHeight);
    }
    return new DOMRect();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SUMMARY = {
  server_time: '2026-12-25T10:00:00+05:30',
  ids_waiting: { count: 0, oldest_waiting_since: null },
  starting_soon: null,
  upcoming_blocks: null,
  today: { courts_in_use_now: 0, bookings_today: 0, free_times_today: 0, players_today: 0 },
};

function renderBar(role: StaffRole = 'super_admin', title = 'Rules & regulations') {
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(queryKeys.admin.home, SUMMARY);
  queryClient.setQueryDefaults(queryKeys.admin.home, { enabled: false });
  const view = renderRoutes(
    [
      {
        path: '/admin',
        element: <StaffLayout />,
        children: [
          { index: true, element: <p>Home</p> },
          { path: 'terms', element: <p>Rules</p>, handle: { title } },
        ],
      },
    ],
    {
      initialPath: '/admin/terms',
      session: makeSession(makeMe({ role, verified_until: null })),
      queryClient,
    },
  );
  const bar = screen.getAllByRole('banner')[1];
  return { ...view, bar };
}

const resizeBar = (height: number) => {
  barHeight = height;
  act(() => {
    for (const o of observers) {
      if (o.targets.length) o.callback([], {} as ResizeObserver);
    }
  });
};

const published = () => document.documentElement.style.getPropertyValue(STAFF_APPBAR_HEIGHT);

describe('the staff phone bar at large text', () => {
  it('wraps the page title instead of cutting it off', () => {
    const { bar } = renderBar();
    const title = within(bar).getByText('Rules & regulations');
    expect(title).not.toHaveClass('truncate');
    expect(title).toHaveClass('min-w-0', 'break-words');
    expect(title.parentElement).toHaveClass('flex', 'flex-wrap');
  });

  it('moves the title to a row of its own when less than 8rem would be left for it', () => {
    const { bar } = renderBar();
    // The bar is a size container, so the rule follows the room in rem (the text size).
    expect(bar).toHaveClass('@container');
    const title = within(bar).getByText('Rules & regulations');
    const classes = title.className.split(/\s+/);
    // Role tag shown (360 px and wider): 1 + 2.75 + 0.75 + 8 + 0.75 + the tag + 1 rem.
    expect(classes).toEqual(
      expect.arrayContaining([
        'min-[360px]:@max-[21rem]:order-last',
        'min-[360px]:@max-[21rem]:basis-full',
      ]),
    );
    // Role tag hidden (under 360 px): 1 + 2.75 + 0.75 + 8 + 1 rem.
    expect(classes).toEqual(
      expect.arrayContaining(['@max-[13.5rem]:order-last', '@max-[13.5rem]:basis-full']),
    );
    // The role tag then stays on the first row, at its end.
    const tag = within(bar).getByText('Super admin').closest('span')!;
    expect(tag.className).toContain('min-[360px]:@max-[21rem]:ml-auto');
    expect(tag).toHaveClass('max-[359px]:hidden');
  });

  it("an Admin's shorter role tag leaves the title its 8rem down to a narrower bar", () => {
    const { bar } = renderBar('admin');
    const title = within(bar).getByText('Rules & regulations');
    expect(title.className).toContain('min-[360px]:@max-[18.75rem]:order-last');
    expect(title.className).not.toContain('@max-[21rem]');
    const tag = within(bar).getByText('Admin').closest('span')!;
    expect(tag.className).toContain('min-[360px]:@max-[18.75rem]:ml-auto');
  });

  it('draws the mark at the compact size (2rem) inside the 2.75rem home link', () => {
    const { bar } = renderBar();
    const mark = within(bar).getByRole('img', { name: 'Ahmedabad University' });
    // The mark's size changes nothing beside it: the link around it is 2.75rem whatever the mark
    // (44 px at normal text, 88 px at 200%), so the title's room is set by the link (OWN_ROW).
    expect(mark).toHaveClass('h-8', 'w-8');
    expect(mark.className).not.toMatch(/size-\[32px\]/);
    // The link stays a 44 px target at least (#92).
    expect(mark.closest('a')).toHaveClass('min-h-11', 'min-w-11');
  });

  it('hides the role tag where it cannot sit beside the mark (round 3: 200% text on a 360 to 374 px phone)', () => {
    // Super admin: 1 + 2.75 + 0.75 + the tag (6.2 to 6.7rem) + 1 rem; Admin's tag is 4.5rem.
    const superAdmin = within(renderBar('super_admin').bar)
      .getByText('Super admin')
      .closest('span')!;
    expect(superAdmin).toHaveClass('@max-[11.75rem]:hidden', 'max-[359px]:hidden');
  });

  it("hides an Admin's role tag where it cannot sit beside the mark", () => {
    const admin = within(renderBar('admin').bar).getByText('Admin').closest('span')!;
    expect(admin).toHaveClass('@max-[10rem]:hidden', 'max-[359px]:hidden');
  });

  it('keeps the bar at least 56 px at normal text', () => {
    const { bar } = renderBar();
    expect(bar.firstElementChild).toHaveClass('min-h-appbar');
  });
});

describe('the staff phone bar publishes its height', () => {
  it('as --staff-appbar-height on <html>, and again whenever it changes', () => {
    renderBar();
    expect(published()).toBe('56px');
    resizeBar(136.5);
    expect(published()).toBe('136.5px');
  });

  it('drops it while the bar is not drawn (the desktop layout) and when the layout goes', () => {
    const { unmount } = renderBar();
    resizeBar(0);
    expect(published()).toBe('');
    resizeBar(88);
    expect(published()).toBe('88px');
    unmount();
    expect(published()).toBe('');
  });

  it('the title changes with the page, and the bar is measured again', async () => {
    const { router, bar } = renderBar('admin');
    await act(() => router.navigate('/admin'));
    expect(within(bar).getByText('Sports Office')).toBeInTheDocument();
    resizeBar(56);
    expect(published()).toBe('56px');
  });
});
