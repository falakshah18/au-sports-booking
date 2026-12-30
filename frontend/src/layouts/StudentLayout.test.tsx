import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeMe, makeSession, renderRoutes } from '@/test/utils';
import { STUDENT_APPBAR_HEIGHT, StudentLayout } from './StudentLayout';

function renderLayout() {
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
}

describe('StudentLayout home link: the official logo, never "AU"', () => {
  it('is a 44 px touch target named once, with the full-colour logo on the light bar', () => {
    renderLayout();
    const link = screen.getByRole('link', { name: 'Ahmedabad University Sports Booking home' });
    expect(link).toHaveAttribute('href', '/book');
    expect(link).toHaveClass('inline-flex', 'min-h-11', 'items-center');
    const logo = within(link).getByRole('img', { name: 'Ahmedabad University' });
    expect(logo.getAttribute('src')).toMatch(/au-logo\.webp/);
    expect(logo.getAttribute('src')).not.toMatch(/reverse/);
    // The link's name is its aria-label alone: one link with the app's name.
    expect(
      screen.getAllByRole('link', { name: /Ahmedabad University Sports Booking/ }),
    ).toHaveLength(1);
  });

  it('never shows the University as "AU"', () => {
    renderLayout();
    expect(document.body.textContent).not.toMatch(/\bAU\b/);
    for (const element of document.body.querySelectorAll('[aria-label], [alt]')) {
      expect(element.getAttribute('aria-label') ?? '').not.toMatch(/\bAU\b/);
      expect(element.getAttribute('alt') ?? '').not.toMatch(/\bAU\b/);
    }
  });
});

describe('StudentLayout for staff booking a court for themselves (ADR-017)', () => {
  function renderAs(role: 'student' | 'admin' | 'super_admin') {
    renderRoutes(
      [
        {
          path: '/book',
          element: <StudentLayout />,
          children: [{ index: true, element: <p>Book page</p> }],
        },
      ],
      {
        initialPath: '/book',
        session: makeSession(
          makeMe({
            role,
            full_name: 'Ravi Kumar',
            ...(role === 'student' ? {} : { verified_until: null }),
          }),
        ),
      },
    );
  }

  const linkNames = () =>
    screen.getAllByRole('link').map((link) => link.getAttribute('href') ?? '');

  it.each(['admin', 'super_admin'] as const)(
    'gives %s a way back to the sports office instead of the student Profile',
    (role) => {
      renderAs(role);
      const back = screen.getAllByRole('link', { name: 'Sports office' });
      // Desktop top bar and the mobile bottom tab.
      expect(back).toHaveLength(2);
      for (const link of back) expect(link).toHaveAttribute('href', '/admin');
      expect(linkNames()).not.toContain('/profile');
      for (const nav of screen.getAllByRole('navigation', { name: 'Main' })) {
        expect(within(nav).queryByText('Profile')).toBeNull();
      }
    },
  );

  it('never shows a student a link to the staff pages', () => {
    renderAs('student');
    expect(screen.queryByRole('link', { name: 'Sports office' })).not.toBeInTheDocument();
    expect(linkNames().some((href) => href.startsWith('/admin'))).toBe(false);
    expect(linkNames()).toContain('/profile');
  });
});

describe('StudentLayout: room at the bottom (raters, 22 Dec 2026)', () => {
  it('keeps the page clear of the tab bar and the home indicator, or of the install card', () => {
    renderLayout();
    const main = screen.getByRole('main');
    // The install card (features/install) sets --install-card-space while it shows, and the
    // toasts --toast-space (useToastSpace, F-10): the page can then scroll its last line above
    // them as well as above the tabs; on a desktop, 4rem or a toast's space.
    expect(main.className).toContain(
      'pb-[max(calc(var(--spacing-tabbar)+env(safe-area-inset-bottom)+2rem),var(--install-card-space,0px),var(--toast-space,0px))]',
    );
    expect(main.className).toContain('lg:pb-[max(4rem,var(--toast-space,0px))]');
  });
});

/*
 * QA 26 Dec 2026, round 4: the bar grows with the text (staff booking a court have it on phones
 * too: 89 px at 200% text on a 390 px phone), but the page's scroll padding assumed 56 px, so a
 * control focused just under it was scrolled to 88 px, its focus ring under the bar. The bar now
 * publishes its real height, as StaffLayout's phone bar does (usePublishedHeight).
 */
describe("StudentLayout's bar publishes its height", () => {
  it('as --student-appbar-height on <html>, and removes it when the layout goes', () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      return this.tagName === 'HEADER' ? new DOMRect(0, 0, 390, 89) : new DOMRect();
    });
    const view = renderRoutes(
      [
        {
          path: '/book',
          element: <StudentLayout />,
          children: [{ index: true, element: <p>Book page</p> }],
        },
      ],
      {
        initialPath: '/book',
        session: makeSession(
          makeMe({ role: 'admin', full_name: 'Ravi Kumar', verified_until: null }),
        ),
      },
    );
    const value = () => document.documentElement.style.getPropertyValue(STUDENT_APPBAR_HEIGHT);
    expect(STUDENT_APPBAR_HEIGHT).toBe('--student-appbar-height');
    expect(value()).toBe('89px');
    view.unmount();
    expect(value()).toBe('');
    vi.restoreAllMocks();
  });
});

describe('StudentLayout: the credit line every page ends with', () => {
  it('is the last thing in main, so the tabs and a toast stay clear of it', () => {
    renderLayout();
    const main = screen.getByRole('main');
    const credit = document.querySelector<HTMLElement>('[data-site-credit]')!;
    expect(credit).not.toBeNull();
    expect(credit.closest('main')).toBe(main);
    expect(main.lastElementChild).toBe(credit);
    expect(credit.textContent).toBe('Developed by the Centre for Learning Futures');
    // The page grows to fill the window, so on a short page the credit sits at the bottom of the
    // screen instead of floating halfway down (30 Dec 2026).
    expect(main.className).toContain('flex-col');
    expect(credit.previousElementSibling!.className).toContain('flex-1');
    // The room under the page (the tabs, the home indicator, a toast) is still main's own padding.
    expect(main.className).toContain('pb-[max(calc(var(--spacing-tabbar)');
  });

  it('shows on the desktop bar too (one page, one credit line)', () => {
    renderLayout();
    expect(document.querySelectorAll('[data-site-credit]')).toHaveLength(1);
  });
});
