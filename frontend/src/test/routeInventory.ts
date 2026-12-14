import { isValidElement, type ReactNode } from 'react';
import { Navigate, type RouteObject } from 'react-router';
import {
  DEFAULT_STUDENT_STAGES,
  RedirectIfSignedIn,
  RequireStaff,
  RequireStudent,
  RootRedirect,
  type RequireStaffProps,
  type RequireStudentProps,
} from '@/auth/guards';
import { can, type Permission } from '@/auth/permissions';
import { studentStage, type StudentStage } from '@/auth/stage';
import { isStaffRole, type Me } from '@/lib/api/types';

/**
 * Every page of the app, read from the route objects in src/router.tsx (not a hand-kept list), so a
 * route added there is picked up by the tests that walk it (the axe scan, #92).
 */

/** A guard element on the way down to a page, read from its props. */
export type RouteGuard =
  | { kind: 'signed_out' }
  | { kind: 'student'; allow: readonly StudentStage[] }
  | { kind: 'staff'; permission?: Permission };

export interface PageRoute {
  /** Absolute path, e.g. "/admin/today". "*" is the not-found page. */
  path: string;
  /** Guards from the root down, in order. */
  guards: RouteGuard[];
}

export interface RedirectRoute {
  path: string;
  /** Where it sends people: a path, or "home" for `RootRedirect` (each user's own home). */
  to: string;
}

export interface RouteInventory {
  pages: PageRoute[];
  redirects: RedirectRoute[];
}

function join(base: string, path: string): string {
  if (path === '*') return '*';
  if (path.startsWith('/')) return path;
  return `${base.replace(/\/$/, '')}/${path}`;
}

function guardOf(element: ReactNode): RouteGuard | null {
  if (!isValidElement(element)) return null;
  if (element.type === RequireStudent) {
    const { allow } = element.props as RequireStudentProps;
    return { kind: 'student', allow: allow ?? DEFAULT_STUDENT_STAGES };
  }
  if (element.type === RequireStaff) {
    const { permission } = element.props as RequireStaffProps;
    return { kind: 'staff', permission };
  }
  if (element.type === RedirectIfSignedIn) return { kind: 'signed_out' };
  return null;
}

function redirectOf(element: ReactNode): string | null {
  if (!isValidElement(element)) return null;
  if (element.type === Navigate) return String((element.props as { to: unknown }).to);
  if (element.type === RootRedirect) return 'home';
  return null;
}

/** Walk the route tree: leaves with a page are pages, `<Navigate>` leaves are redirects. */
export function routeInventory(routes: RouteObject[]): RouteInventory {
  const pages: PageRoute[] = [];
  const redirects: RedirectRoute[] = [];

  function walk(list: RouteObject[], base: string, guards: RouteGuard[]) {
    for (const route of list) {
      const path = route.index ? base : route.path ? join(base, route.path) : base;
      const guard = guardOf(route.element);
      const chain = guard ? [...guards, guard] : guards;
      const to = redirectOf(route.element);
      if (to !== null) {
        redirects.push({ path: path || '/', to });
      } else if (route.children?.length) {
        walk(route.children, path, chain);
      } else if (route.lazy || route.element || route.Component) {
        pages.push({ path: path || '/', guards: chain });
      }
    }
  }

  walk(routes, '/', []);
  return { pages, redirects };
}

/** What a signed-in user (or null) sees on a page with these guards. */
export type GuardOutcome = 'page' | 'no_access' | 'redirect';

export function guardOutcome(me: Me | null, guards: readonly RouteGuard[]): GuardOutcome {
  let outcome: GuardOutcome = 'page';
  for (const guard of guards) {
    if (guard.kind === 'signed_out') {
      if (me) return 'redirect';
      continue;
    }
    if (!me) return 'redirect';
    if (guard.kind === 'student') {
      if (isStaffRole(me.role) || !guard.allow.includes(studentStage(me))) return 'redirect';
      continue;
    }
    if (!isStaffRole(me.role)) return 'redirect';
    // RequireStaff shows "You don't have access" in place (the URL stays); deeper guards never run.
    if (guard.permission && !can(me, guard.permission)) outcome = 'no_access';
    if (outcome === 'no_access') return outcome;
  }
  return outcome;
}
