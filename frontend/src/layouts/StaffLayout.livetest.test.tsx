import { describe, expect, it } from 'vitest';
import { createTestQueryClient, makeMe, makeSession, renderRoutes } from '@/test/utils';
import { StaffLayout } from './StaffLayout';
import { StudentLayout } from './StudentLayout';

/*
 * Live test of #354 (23 Dec 2026): the short-screen rules are for phones held sideways (the
 * app bar and the tabs scroll with the page). A short desktop window (1280 x 480) has neither, so
 * it keeps the desktop's own bottom padding (it got the phone's 2rem instead of 4rem).
 */
function renderShell() {
  const me = makeMe({ role: 'super_admin', full_name: 'Sonia Mehta', verified_until: null });
  return renderRoutes(
    [
      {
        path: '/admin',
        element: <StaffLayout />,
        children: [{ index: true, element: <p>Home page</p> }],
      },
    ],
    { initialPath: '/admin', session: makeSession(me), queryClient: createTestQueryClient() },
  );
}

describe('StaffLayout — short screens are a phone rule', () => {
  it('the phone short-screen bottom padding never applies to the desktop layout', () => {
    renderShell();
    const classes = document.getElementById('main')!.className.split(/\s+/);
    expect(classes).toContain(
      'max-lg:[@media(max-height:500px)]:pb-[max(2rem,var(--install-card-space,0px),var(--toast-space,0px))]',
    );
    // The desktop's 4rem, or a toast's space while one shows (F-10).
    expect(classes).toContain('lg:pb-[max(4rem,var(--toast-space,0px))]');
    expect(classes.filter((c) => c.startsWith('[@media(max-height:500px)]:'))).toEqual([]);
  });
});

describe('StaffLayout — marked for the short-screen toast rule (index.css)', () => {
  it('marks the staff shell, whose tabs and bars join the page on a short screen', () => {
    renderShell();
    const shell = document.querySelector('[data-staff-shell]');
    expect(shell).not.toBeNull();
    expect(shell).toContainElement(document.querySelector('[data-bottom-tabs]'));
    expect(document.querySelector('[data-bottom-tabs]')!.className).toMatch(
      /\[@media\(max-height:500px\)\]:static/,
    );
  });

  it('the student shell is not marked: its tabs stay fixed, so its toasts keep the tab lift', () => {
    renderRoutes(
      [
        {
          path: '/book',
          element: <StudentLayout />,
          children: [{ index: true, element: <p>Book page</p> }],
        },
      ],
      { initialPath: '/book', session: makeSession(makeMe({ full_name: 'Aarav Shah' })) },
    );
    expect(document.querySelector('[data-bottom-tabs]')).not.toBeNull();
    expect(document.querySelector('[data-staff-shell]')).toBeNull();
  });
});
