/**
 * Every route of the app. Pages are lazy-loaded from src/features/<feature>/<Name>Page.tsx and
 * must `export default` their component. Route `handle` = { title, screens, step, ... }
 * (see layouts/routeHandle.ts). Guards: RequireStudent (by student stage), RequireStaff
 * (optionally by permission), RedirectIfSignedIn (login).
 */
import { type ComponentType } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { RedirectIfSignedIn, RequireStaff, RequireStudent, RootRedirect } from '@/auth/guards';
import type { Permission } from '@/auth/permissions';
import { FullPageSpinner } from '@/components/ui';
import NotFoundPage from '@/features/errors/NotFoundPage';
import { RouteErrorBoundary } from '@/features/errors/RouteErrorBoundary';
import { OnboardingLayout } from '@/layouts/OnboardingLayout';
import { RootLayout } from '@/layouts/RootLayout';
import type { RouteHandle } from '@/layouts/routeHandle';
import { StaffLayout } from '@/layouts/StaffLayout';
import { StudentLayout } from '@/layouts/StudentLayout';

type PageModule = { default: ComponentType };

/** `lazy` for a page module with a default export. */
const page = (load: () => Promise<PageModule>) => async () => ({
  Component: (await load()).default,
});

/** A staff page that also needs a permission (others see "You don't have access to this page"). */
function staffPage(
  path: string,
  permission: Permission | null,
  load: () => Promise<PageModule>,
  handle: RouteHandle,
): RouteObject {
  const leaf: RouteObject = { index: true, lazy: page(load), handle };
  return permission
    ? { path, element: <RequireStaff permission={permission} />, children: [leaf] }
    : { path, children: [leaf] };
}

export const routes: RouteObject[] = [
  {
    id: 'root',
    element: <RootLayout />,
    errorElement: <RouteErrorBoundary />,
    hydrateFallbackElement: <FullPageSpinner />,
    children: [
      { index: true, element: <RootRedirect /> },

      /* ── Sign in ─────────────────────────────────────────────────────────── */
      {
        element: <RedirectIfSignedIn />,
        children: [
          {
            path: 'login',
            lazy: page(() => import('@/features/auth/LoginPage')),
            handle: { title: 'Sign in', screens: ['S01'] } satisfies RouteHandle,
          },
        ],
      },

      /* ── Privacy notice: public, works signed out ─────────────────────────── */
      {
        element: <OnboardingLayout />,
        children: [
          {
            path: 'privacy',
            lazy: page(() => import('@/features/privacy/PrivacyPage')),
            handle: { title: 'Privacy notice', screens: [] } satisfies RouteHandle,
          },
        ],
      },

      /* ── Student onboarding & status pages ───────────────────────────────── */
      {
        // 'pending' too: S04 "Change my photos" re-opens the photos page (the API only
        // refuses APPROVED students). pages.md lists pending students here.
        element: (
          <RequireStudent
            allow={['needs_onboarding', 'rejected', 'expired', 'pending']}
            sendsPhotos
          />
        ),
        children: [
          {
            element: <OnboardingLayout />,
            children: [
              {
                path: 'onboarding',
                children: [
                  { index: true, element: <Navigate to="/onboarding/photos" replace /> },
                  // Old links to the removed programme step land on the photos.
                  { path: 'details', element: <Navigate to="/onboarding/photos" replace /> },
                  {
                    path: 'photos',
                    lazy: page(() => import('@/features/onboarding/PhotosPage')),
                    handle: {
                      title: 'ID card photos',
                      appBarTitle: 'Set up your account',
                      screens: ['S03'],
                    } satisfies RouteHandle,
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        element: <RequireStudent allow={['pending']} />,
        children: [
          {
            element: <OnboardingLayout />,
            children: [
              {
                path: 'pending',
                lazy: page(() => import('@/features/onboarding/PendingPage')),
                handle: { title: 'Waiting for approval', screens: ['S04'] } satisfies RouteHandle,
              },
            ],
          },
        ],
      },
      {
        element: <RequireStudent allow={['rejected']} />,
        children: [
          {
            element: <OnboardingLayout />,
            children: [
              {
                path: 'rejected',
                lazy: page(() => import('@/features/onboarding/RejectedPage')),
                handle: { title: 'Photos not accepted', screens: ['S11'] } satisfies RouteHandle,
              },
            ],
          },
        ],
      },
      {
        element: <RequireStudent allow={['expired']} />,
        children: [
          {
            element: <OnboardingLayout />,
            children: [
              {
                path: 'reverify',
                lazy: page(() => import('@/features/onboarding/ReverifyPage')),
                handle: { title: 'Access ended', screens: ['S13'] } satisfies RouteHandle,
              },
            ],
          },
        ],
      },

      {
        // The terms and conditions (#150, G27): every student stage may read them. They are the
        // rules gate (ADR-014, decided 18 Dec 2026): a student who has not accepted the current
        // version is sent here BEFORE they send ID photos (first sign-in, after a rejection, at
        // every renewal) and agrees on this page (`POST /me/terms`); an approved student only
        // when the Super admin publishes new rules. Staff who book courts for themselves accept
        // them here too, before their first booking (ADR-017); other staff go to /admin.
        element: (
          <RequireStudent
            termsGate
            staffToo
            allow={['needs_onboarding', 'pending', 'rejected', 'expired', 'approved']}
          />
        ),
        children: [
          {
            element: <OnboardingLayout />,
            children: [
              {
                path: 'terms',
                lazy: page(() => import('@/features/terms/TermsPage')),
                handle: {
                  title: 'Terms and conditions',
                  screens: [],
                } satisfies RouteHandle,
              },
            ],
          },
        ],
      },

      /* ── Approved students ────────────────────────────────────────────────── */
      {
        // Students who aren't approved yet can look at the times (read-only, with a banner back to
        // their status page — pages.md); booking itself is refused by the server. Staff book
        // courts for themselves here too (ADR-017, 19 Dec 2026).
        element: <RequireStudent staffToo allow={['pending', 'rejected', 'expired', 'approved']} />,
        children: [
          {
            element: <StudentLayout />,
            children: [
              {
                // Old "Invite friends" links still open the time: /book?sport=&venue=&start=
                path: 'book',
                lazy: page(() => import('@/features/booking/BookPage')),
                handle: {
                  title: 'Book a court',
                  screens: ['S05', 'S06', 'S07', 'S08', 'SD01', 'SD02'],
                } satisfies RouteHandle,
              },
            ],
          },
        ],
      },
      {
        // Staff see and cancel their own bookings here too (ADR-017).
        element: <RequireStudent staffToo />,
        children: [
          {
            element: <StudentLayout />,
            children: [
              {
                path: 'my-bookings',
                lazy: page(() => import('@/features/my-bookings/MyBookingsPage')),
                handle: { title: 'My bookings', screens: ['S09', 'S10'] } satisfies RouteHandle,
              },
            ],
          },
        ],
      },
      {
        // Student only: the ID check and renewal copy do not apply to staff (sent to /admin).
        element: <RequireStudent />,
        children: [
          {
            element: <StudentLayout />,
            children: [
              {
                path: 'profile',
                lazy: page(() => import('@/features/profile/ProfilePage')),
                handle: { title: 'Profile & rules', screens: ['S12'] } satisfies RouteHandle,
              },
            ],
          },
        ],
      },

      /* ── Staff (/admin/*) ─────────────────────────────────────────────────── */
      {
        path: 'admin',
        element: <RequireStaff />,
        children: [
          // Earlier addresses of pages that moved (pages.md §3), behind the same staff check: a
          // bookmark or an old email link opens the page that replaced it (QA 25 Dec 2026, F-10).
          { path: 'live', element: <Navigate to="/admin/today" replace /> },
          { path: 'analytics', element: <Navigate to="/admin/history" replace /> },
          { path: 'audit-logs', element: <Navigate to="/admin/audit" replace /> },
          {
            element: <StaffLayout />,
            children: [
              {
                index: true,
                lazy: page(() => import('@/features/staff-home/StaffHomePage')),
                handle: { title: 'Home', screens: ['AD01', 'AD10', 'AM01'] } satisfies RouteHandle,
              },
              staffPage('today', 'view_bookings', () => import('@/features/today/TodayPage'), {
                title: 'Today',
                screens: ['AD02', 'AD11', 'AM02', 'AM03', 'AM12'],
              }),
              staffPage(
                'verifications',
                'review_ids',
                () => import('@/features/verifications/VerificationsPage'),
                {
                  title: 'ID checks',
                  screens: ['AD03', 'AM04', 'AM05', 'AM06'],
                },
              ),
              staffPage('blocks', 'block_courts', () => import('@/features/blocks/BlocksPage'), {
                title: 'Block courts',
                screens: ['AD04', 'AM07', 'AM08', 'AM09'],
              }),
              staffPage('staff', 'manage_staff', () => import('@/features/staff/StaffPage'), {
                title: 'Staff & roles',
                screens: ['AD05', 'AD06'],
              }),
              staffPage(
                'settings',
                'manage_setup',
                () => import('@/features/settings/SettingsPage'),
                {
                  title: 'Booking rules',
                  screens: ['AD08'],
                },
              ),
              staffPage('sports', 'manage_setup', () => import('@/features/sports/SportsPage'), {
                title: 'Sports & courts',
                screens: [],
              }),
              staffPage('rules', 'manage_setup', () => import('@/features/rules/RulesPage'), {
                title: 'Rules & regulations',
                screens: [],
              }),
              staffPage(
                'privacy',
                'manage_setup',
                () => import('@/features/privacy/PrivacyEditorPage'),
                { title: 'Privacy notice', screens: [] },
              ),
              staffPage('history', 'view_history', () => import('@/features/history/HistoryPage'), {
                title: 'History & export',
                screens: ['AD09'],
              }),
              staffPage('audit', 'view_audit_log', () => import('@/features/audit/AuditPage'), {
                title: 'Activity log',
                screens: [],
              }),
              staffPage('more', null, () => import('@/features/more/MorePage'), {
                title: 'More',
                screens: ['AM10'],
              }),
            ],
          },
        ],
      },

      {
        path: '*',
        element: <NotFoundPage />,
        handle: { title: 'Page not found', screens: [] } satisfies RouteHandle,
      },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
