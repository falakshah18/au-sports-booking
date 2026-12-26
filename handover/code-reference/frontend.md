# Frontend code reference

For the developers who take over the web app in `frontend/`. Everything here was read from the
code in this repository. Where a statement could not be checked it says `unverified`. Updated on
22 Dec 2026 for the branch `feat/au-native-final`: the privacy notice Super admins edit, the
student and staff panels in the AU Native look, and the University always named "Ahmedabad
University" (never "AU") in what users read. Updated again the same day for agreeing again
whenever the terms or the privacy notice change, and the **Back** link on `/terms` and `/privacy`.
Updated on 23 Dec 2026 for `feat/live-test-install-cost`: the install popup (6.12), the live
cross-browser suite (section 11) and the fixes from the live rater tests on every panel.

Install and run commands are in [`frontend/README.md`](../../frontend/README.md). The API the app
calls is described in [`docs/03-architecture/api-design.md`](../../docs/03-architecture/api-design.md).

## Contents

1. [Stack](#1-stack)
2. [Folder structure](#2-folder-structure)
3. [Routes](#3-routes)
4. [Sessions, student stages and roles](#4-sessions-student-stages-and-roles)
5. [API client, cookies, CSRF and polling](#5-api-client-cookies-csrf-and-polling)
6. [Features, folder by folder](#6-features-folder-by-folder)
7. [Shared code](#7-shared-code)
8. [Mock mode](#8-mock-mode)
9. [Environment variables](#9-environment-variables)
10. [npm scripts](#10-npm-scripts)
11. [Tests](#11-tests)
12. [PWA and service worker](#12-pwa-and-service-worker)
13. [Build checks and performance budget](#13-build-checks-and-performance-budget)
14. [Known issues](#14-known-issues)

## 1. Stack

| Part          | Choice                                                                           |
| ------------- | -------------------------------------------------------------------------------- |
| UI            | React 19, TypeScript (strict), function components                               |
| Build         | Vite 8, `@vitejs/plugin-react`                                                   |
| Styling       | Tailwind CSS 4 (theme tokens in `src/styles/index.css`), `clsx`                  |
| Routing       | React Router 8, `createBrowserRouter`, every page lazy-loaded                    |
| Server state  | TanStack Query 5 (no `useEffect` fetching)                                       |
| Icons, fonts  | `lucide-react`; Playfair Display and Source Sans 3 self-hosted via `@fontsource` (the reading pages used Roboto from 21 to 23 Dec 2026; `@fontsource/roboto` is still in `package.json` but unused, open item 50) |
| Sign-in       | `@react-oauth/google` (Google Identity Services)                                 |
| Photos        | `browser-image-compression`, `heic2any` (dev builds only, see 6.2)               |
| Tests         | Vitest, Testing Library, MSW, axe-core, Playwright                               |

Path alias: `@/` means `frontend/src/`. The app is a single-page app served as static files by
nginx (`deploy/nginx/Dockerfile` builds `dist/` and copies it in).

## 2. Folder structure

```
frontend/
  index.html            shell; preloads three font files (Source Sans 3 400 and 600, Playfair Display 700)
                        and the sign-in photo for the screen's shape; CSP nonce meta tag; the only <title>
  public/               mockServiceWorker.js (dev only; the build deletes it from dist/), robots.txt,
                        favicon.ico (written by `pnpm brand:build`), 404.html (Firebase's page for missing files)
  scripts/              check-dist.mjs, check-budget.mjs, build-brand-assets.mjs
  e2e/                  Playwright specs, helpers, fixtures, stack.ts (start/stop the Docker stack)
  e2e-live/             read-only Playwright checks of the deployed site (playwright.live.config.ts, section 11)
  playwright.config.ts, playwright.mocks.config.ts, playwright.live.config.ts
                        Docker stack; `pnpm e2e:mocks` (install, History, layout and native-field specs on `pnpm dev:mocks`); the live site
  src/
    main.tsx            entry: fonts, CSS, optional mock backend (dev), render, register service worker (prod)
    App.tsx             QueryClientProvider, ToastProvider, RouterProvider, UpdateNotifier
    router.tsx          every route, its guard and its metadata
    auth/               session, student stages, permissions, route guards
    components/         shared pieces; components/ui is the UI kit, import it from '@/components/ui'
    layouts/            page shells (Root, Student, Onboarding, Staff) and navigation config
    lib/                api/ (client, endpoints, types, query keys, error copy), env, time, text helpers
    features/<name>/    one folder per page area (section 6)
    mocks/              in-browser mock backend (MSW)
    dev/                PersonaSwitcher (dev only)
    pwa/                service worker source and its page-side code
    styles/index.css    Tailwind theme tokens and base styles
    assets/brand/       the University's official logo (au-logo*, au-mark*), generated icons, manifest.json
    assets/invite/, assets/sports/   the University's facility photos (sport tiles, banners, invite card, sign-in page)
    test/               shared test set-up and helpers
```

Tests sit next to the code they test as `*.test.ts(x)`.

## 3. Routes

All routes are in `src/router.tsx` under one root route (`RootLayout`, error boundary
`RouteErrorBoundary`). Unknown paths show `NotFoundPage`. Section 4 explains the guards and stages.

The student pages use the "AU Native" look (pull request #317, merged 20 Dec 2026); the staff pages
follow it on this branch. The browser tab title is `<page title> · Ahmedabad University Sports
Booking` (`RootLayout`).

### Everyone

| Path       | Who can open it                                | Page component                 | Purpose                                                                  |
| ---------- | ---------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------ |
| `/`        | Any signed-in user; signed out goes to /login  | `RootRedirect` (`auth/guards`) | Sends the user to their home (section 4).                                |
| `/login`   | Signed-out only (signed in is redirected away) | `features/auth/LoginPage`      | Google sign-in. Honours `?next=` for a same-site return path.            |
| `/privacy` | Anyone, signed in or not                       | `features/privacy/PrivacyPage` | "Privacy notice": the text a Super admin last published (`GET /privacy`), else the built-in notice. |

### Students (and staff who may book)

| Path                  | Who can open it                                                                                      | Page component                        | Purpose                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------- |
| `/onboarding`         | Same as `/onboarding/photos`                                                                         | redirect                              | Goes to `/onboarding/photos`.                                                           |
| `/onboarding/details` | Same as `/onboarding/photos`                                                                         | redirect                              | Old link; goes to `/onboarding/photos`.                                                 |
| `/onboarding/photos`  | Student who is new, rejected, expired or pending and allowed to send photos; terms accepted first    | `features/onboarding/PhotosPage`      | Pick and send both ID card photos with a consent tick.                                  |
| `/pending`            | Student waiting for an ID check                                                                      | `features/onboarding/PendingPage`     | Waiting screen. Re-checks `GET /me` every 30 s and moves on once approved.              |
| `/rejected`           | Student whose photos were rejected                                                                   | `features/onboarding/RejectedPage`    | Shows the staff reason and the way back to the photos page.                             |
| `/reverify`           | Student whose access ended                                                                           | `features/onboarding/ReverifyPage`    | Explains the expiry and starts a new ID check.                                          |
| `/terms`              | Any student stage; staff who can book                                                                | `features/terms/TermsPage`            | Shows the current rules and records agreement to them and the privacy notice (`POST /me/terms`). |
| `/book`               | Students who are pending, rejected, expired (read-only) or approved; staff who can book              | `features/booking/BookPage`           | Pick a sport, see the day's grid, book a whole court. Also opens from invite links `?sport=&venue=&start=`. |
| `/my-bookings`        | Approved students; staff who can book                                                                | `features/my-bookings/MyBookingsPage` | Upcoming and past bookings, cancel.                                                     |
| `/profile`            | Approved students only (staff are sent to `/admin`)                                                  | `features/profile/ProfilePage`        | The student's details and the booking rules in plain words.                             |

### Staff (`/admin/*`)

`/admin` requires a staff role. A staff member without the permission for a page sees "You don't
have access to this page" (`components/NoAccess`). Students opening any `/admin` URL are sent to
their own home.

| Path                   | Permission needed | Page component                             | Purpose                                                           |
| ---------------------- | ----------------- | ------------------------------------------ | ----------------------------------------------------------------- |
| `/admin`               | any staff role    | `features/staff-home/StaffHomePage`        | Home: tasks that need action, today's numbers, next hour's games. |
| `/admin/today`         | `view_bookings`   | `features/today/TodayPage`                 | Today's courts and bookings; open a booking, cancel with a reason. |
| `/admin/verifications` | `review_ids`      | `features/verifications/VerificationsPage` | ID checks: review, approve, reject, manage access, delete photos. |
| `/admin/blocks`        | `block_courts`    | `features/blocks/BlocksPage`               | Block courts (single day or weekly series) with a clash preview.  |
| `/admin/staff`         | `manage_staff`    | `features/staff/StaffPage`                 | Staff list, add, change role, remove.                             |
| `/admin/settings`      | `manage_setup`    | `features/settings/SettingsPage`           | Booking rules (hours, slot length, limits, renewal period).       |
| `/admin/sports`        | `manage_setup`    | `features/sports/SportsPage`               | Sports and how many whole courts each has.                        |
| `/admin/rules`         | `manage_setup`    | `features/rules/RulesPage`                 | Edit and publish the rules students agree to.                     |
| `/admin/privacy`       | `manage_setup`    | `features/privacy/PrivacyEditorPage`       | Edit and publish the public privacy notice, with a live preview.  |
| `/admin/history`       | `view_history`    | `features/history/HistoryPage`             | Booking history, three charts, export.                            |
| `/admin/audit`         | `view_audit_log`  | `features/audit/AuditPage`                 | Activity log, its CSV / Excel download, and email problems.       |
| `/admin/more`          | any staff role    | `features/more/MorePage`                   | Mobile menu of the pages that do not fit in the bottom tabs.      |

The earlier addresses `/admin/live`, `/admin/analytics` and `/admin/audit-logs` redirect (a replace)
to `/admin/today`, `/admin/history` and `/admin/audit`, behind the same staff check (25 Dec 2026,
docs/02-design/pages.md §3).

Each route has a `handle` object (`layouts/routeHandle.ts`) with the page `title` (used for the
browser tab title and the staff mobile app bar) and the wireframe screen ids it implements. The tab
title is written with `useDocumentTitle` (`lib/useDocumentTitle.ts`), which renames index.html's own
`<title>`: a rendered `<title>` made React 19 add a second one (23 Dec 2026).

## 4. Sessions, student stages and roles

### Session

`auth/SessionProvider.tsx` runs `GET /me` (TanStack Query key `['me']`) and exposes it through
`useSession()`. Status is `loading`, `authenticated`, `unauthenticated` or `error`. Since 23 Dec 2026
the production app sends `GET /me` on load only when `hasSessionHint()` finds the `csrf_token`
cookie or the `au-sports:signed-in` flag (`lib/api/sessionHint.ts`, `meQueryOptions`); without
either the visitor is `unauthenticated` at once, with no request (auth.md). The provider keeps the
flag in step with the session. `signOut()` calls `POST /auth/logout`, clears the query cache and
the photo draft (memory and IndexedDB, 6.2), tells the browser's other tabs (`announceSignedOut`,
below), and goes to `/login`.

`auth/crossTab.ts` (25 Dec 2026, F-07) carries "signed out" between the tabs of one browser:
`announceSignedOut()` posts `{ type: 'signed-out', tab }` on the BroadcastChannel
`au-sports:session` and writes a new value to the `localStorage` key `au-sports:signed-out`, whose
`storage` event reaches browsers without BroadcastChannel; `onSignedOutElsewhere()` listens to both
(a tab that hears both acts once). Only an explicit Sign out is sent, never a 401. Keep the format
small: tabs can run different builds for a while after a deploy.

`auth/useSessionEvents.ts` listens to two window events the API client fires, and to the other tabs:

| Event                | Fired on                                                | Reaction                                                                                   |
| -------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `au:session-expired` | any 401 except `/auth/*` and `GET /me`                  | Clear cached data, set `me` to null, one toast, go to `/login?next=<current path>`.        |
| `au:access-denied`   | 403 `FORBIDDEN`, `FORBIDDEN_ROLE`, `ACCOUNT_UNVERIFIED` | Re-fetch `GET /me`. First two: toast and go home. `ACCOUNT_UNVERIFIED`: the route guard moves the student on. |
| Sign out in another tab (`onSignedOutElsewhere`) | that tab's `signOut()` (25 Dec 2026) | The same as `au:session-expired`, at once. |

Repeated events inside 3 seconds are handled once. On a 401 a `GET /me` already on its way is
cancelled, so it cannot put the signed-in pages back.

### Student stages

`auth/stage.ts` turns `GET /me` into one stage (`studentStage(me)`):

| Stage              | When                           | Home path            |
| ------------------ | ------------------------------ | -------------------- |
| `needs_onboarding` | `onboarding_complete` is false | `/onboarding/photos` |
| `pending`          | status `PENDING`               | `/pending`           |
| `rejected`         | status `REVOKED`               | `/rejected`          |
| `expired`          | status `EXPIRED`               | `/reverify`          |
| `approved`         | status `APPROVED`              | `/book`              |

Home for staff is `/admin`. A student who must accept new terms or a new privacy notice
(`me.terms.must_accept`, 22 Dec 2026 for the notice) goes to `/terms` first when new or approved; a rejected or expired student is sent there only when they go
to send photos. `agreementChange(me.terms)` says what a student who agreed before owes again:
`rules`, `privacy` (`privacy_accepted_version` is not `privacy_current_version`) or `both`; `/terms`
and `/pending` word their message from it. A student told to visit the sports office (`rejection.allow_reupload` false) cannot
open the photos page and is sent back to `/rejected`.

### Guards (`auth/guards.tsx`)

| Guard                | Used by                | Rule                                                                                                   |
| -------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `RequireStudent`     | student routes         | `allow` lists stages (default: approved only). Other stages go to their own home. Staff go to `/admin`, unless `staffToo` is set and `me.can_book` is true. |
| `RequireStaff`       | `/admin` and each page | Students go to their home. With `permission`, staff without it see `NoAccess`.                         |
| `RedirectIfSignedIn` | `/login`               | Signed-in users go to `?next=` (if a safe same-site path, `auth/next.ts`) or home.                     |
| `RootRedirect`       | `/`                    | Sends the user home.                                                                                   |

Every guard sends the user away with `GuardRedirect` (25 Dec 2026, F-01) rather than
`<Navigate replace>`: it navigates with `replace`, and goes again when a Back or Forward lands on the
page it is sending the user away from (a sheet's history entry coming off as the page unmounts
used to undo the redirect and leave a blank page). A Back to another page is left to that page.
### Roles and permissions

There are three roles: `student`, `admin`, `super_admin` (`lib/api/types.ts`). Permissions are the
ten lowercase strings in `auth/permissions.ts`. `auth/roles.ts` (`ROLE_META`) gives each staff role
its label and Lucide icon: `ShieldUser` for Super admin, `UserCog` for Admin. `RoleTag`, the Staff &
roles pages and the Activity log wording read it.

| Permission         | Student | Admin | Super admin | Used for                                                       |
| ------------------ | :-----: | :---: | :---------: | -------------------------------------------------------------- |
| `view_dashboard`   |   no    |  yes  |     yes     | Staff Home                                                     |
| `view_bookings`    |   no    |  yes  |     yes     | Today                                                          |
| `manage_bookings`  |   no    |  yes  |     yes     | Cancel and override bookings                                   |
| `review_ids`       |   no    |  yes  |     yes     | ID checks                                                      |
| `delete_id_photos` |   no    |  yes  |     yes     | Delete a student's ID photos                                   |
| `block_courts`     |   no    |  yes  |     yes     | Block courts                                                   |
| `manage_setup`     |   no    |  no   |     yes     | Booking rules, Sports & courts, Rules & regulations, Privacy notice, retrying a failed email |
| `manage_staff`     |   no    |  yes  |     yes     | Staff & roles (an Admin may only add, change or remove Admins) |
| `view_history`     |   no    |  yes  |     yes     | History & export                                               |
| `view_audit_log`   |   no    |  yes  |     yes     | Activity log                                                   |

How the frontend applies them:

- `can(subject, permission)` in `auth/permissions.ts`. If the subject has a `permissions` list
  (from `GET /me`), that list decides. Otherwise the built-in role table decides. Students never pass.
- `useCan(permission)` in `auth/useSession.ts` does the same for the signed-in user.
- The UI hides what a role cannot use instead of disabling it. The API is the real check.
- "An Admin manages Admins only" is not a permission. The UI hides the Super admin role choice from
  Admins (`features/staff`); the API refuses anything else.
- Booking a court is not a permission. `me.can_book` (sent by the API) decides whether staff see and
  may open `/book` and `/my-bookings`. Staff who book also agree to the rules (`terms`).

The role table in `auth/permissions.ts` must equal
[`docs/03-architecture/role-permissions.json`](../../docs/03-architecture/role-permissions.json).
That file says a backend test (`backend/tests/unit/test_role_permissions_json.py`) compares it with
both the backend and `permissions.ts`. Change all three together.

Staff navigation (`layouts/staffNav.ts`) maps each page to its permission; `visibleNavItems()` drops
items the user cannot use. The desktop sidebar has three groups: the main items (`PRIMARY_NAV`: Home,
Today, ID checks, Block courts), "Your bookings" (`BOOKING_NAV`: "Book a court" and "My bookings",
shown only when `can_book` is true) and "Manage" (`MORE_NAV`: History & export, Staff & roles, Sports
& courts, Booking rules, Rules & regulations, Privacy notice, Activity log). An Admin sees no Sports &
courts, Booking rules, Rules & regulations or Privacy notice. The mobile More page lists the same
items. Mobile bottom tabs for both staff roles: Home, Today, IDs, Block, More.

## 5. API client, cookies, CSRF and polling

All calls go through `src/lib/api/client.ts`. Pages do not call `fetch` themselves (the one
exception is the CSRF cookie refresh inside the client).

### Request rules (`apiFetch`)

| Topic          | Behaviour                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| URL            | `VITE_API_BASE_URL` (default `/api/v1`) plus the path. Query values that are null, undefined or empty are skipped.         |
| Cookies        | `credentials: 'include'` on every request. The API sets the session cookie; the app never reads or writes it.              |
| Body           | Plain objects are sent as JSON. `FormData`, `Blob`, strings and similar are sent as they are.                              |
| CSRF           | On every method except GET, HEAD and OPTIONS, the `csrf_token` cookie is copied into the `X-CSRF-Token` header. A value that cannot be a header (not visible ASCII) is left out. |
| CSRF retry     | On `403` with code `CSRF_FAILED`, the client fetches `GET /me` (which re-issues the cookie) and sends the request once more. Nothing else is ever retried by the client. |
| Timeouts       | 20 s for JSON, 60 s when the body is `FormData` or `Blob`, 5 minutes for file downloads (`apiDownload`). A timeout is `ApiError` code `TIMEOUT`; a network failure is `NETWORK_ERROR`. |
| Errors         | Every non-2xx becomes an `ApiError { status, code, message, details, requestId, retryAfterSeconds }`. The client reads the API's `{ error_code, message, details }` body and FastAPI's `{ detail }`, and falls back to a code from the status. `requestId` comes from `X-Request-ID`. |
| 429            | `retryAfterSeconds` from the `Retry-After` header (whole seconds), 5 if missing or unusable. `useRetryAfter` counts it down. |
| Session events | 401 fires `au:session-expired`; the three 403 codes in section 4 fire `au:access-denied`. Paths under `/auth/` fire neither. `GET /me` passes `silent401`, so a 401 there just means signed out. |

Files in `src/lib/api/` (all re-exported from `lib/api/index.ts`):

| File               | Contents                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `client.ts`        | `apiFetch`, `apiFetchWithStatus` (also returns the status code), `apiDownload`, `apiUrl`, `ApiError`, `isApiError`, `readCookie` |
| `endpoints.ts`     | One typed function per API endpoint (`getMe`, `createBooking`, `listUsers`, `createBlock`, ...) |
| `types.ts`         | TypeScript types for requests and responses (`Me`, `Booking`, `Settings`, `Role`, ...)         |
| `queryKeys.ts`     | The `queryKeys` factory. Keys are nested so a prefix invalidates everything below it.         |
| `queries.ts`       | Shared hooks: `useMe`, `useSports`, `useVenues`, `useTerms`, `useSlots`, `useQuota`, `useMyBookings`, `useCreateBooking`, `useCancelBooking`, `useSettings`, `useStaffHomeSummary`, plus `invalidateBookingData` and `couldntRefresh` |
| `errors.ts`        | `messageForCode` and `getErrorMessage`: the plain-English sentence for each error code        |
| `useRetryAfter.ts` | Hook that says whether a 429 wait is still running                                            |

Endpoints the app calls (paths under `/api/v1`):

| Area       | Calls                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| Session    | `GET /health`, `POST /auth/google`, `POST /auth/logout`, `GET /me`                                           |
| Terms      | `GET /terms`, `POST /me/terms`, `GET` and `POST /admin/terms`                                                |
| Privacy    | `GET /privacy` (works signed out), `GET` and `POST /admin/privacy`                                           |
| Onboarding | `POST /me/onboarding` (multipart photos)                                                                     |
| Booking    | `GET /sports`, `GET /slots`, `GET /me/quota/today`, `POST /bookings`, `GET /me/bookings`, `POST /bookings/{id}/cancel` |
| Staff home | `GET /admin/home`, `GET /admin/analytics`                                                                    |
| Today      | `GET /admin/bookings/today`, `GET /admin/bookings/roster`, `POST /admin/bookings/{id}/override`, `POST /admin/bookings/manual` |
| ID checks  | `GET /admin/users`, `GET /admin/users/{id}`, `PATCH /admin/users/{id}/status`, `PATCH /admin/users/{id}/verification`, `POST /admin/users/bulk-approve`, `GET /admin/users/{id}/id-card/{side}` (used as an image URL), `DELETE /admin/users/{id}/id-card` |
| Blocks     | `GET` and `POST /admin/blocks`, `POST /admin/blocks/preview`, `PATCH` and `DELETE /admin/blocks/{id}`        |
| Setup      | `GET` and `PATCH /admin/settings`; `GET` and `POST /admin/sports`; `PATCH /admin/sports/{id}` (also as a preview) |
| Staff      | `GET` and `POST /admin/staff`; `PATCH` and `DELETE /admin/staff/{id}`                                        |
| Reports    | `GET /admin/bookings/history` (also the export download), `GET /admin/audit-logs` (also the export download) |
| Email      | `GET /admin/email-outbox/summary`, `GET /admin/email-outbox`, `POST /admin/email-outbox/{id}/retry`         |

### Polling

There are no websockets. Pages poll with TanStack Query `refetchInterval`. Polling pauses in hidden
tabs (`refetchIntervalInBackground: false`) and queries refetch when the window regains focus. Since
23 Dec 2026 polling also pauses while the device is offline: every `refetchInterval` goes through
`pollWhileOnline` / `usePollWhileOnline` (`lib/polling.ts`), and back online a query whose data is
stale refetches (`refetchOnReconnect: true`), then polling picks up again. A failed poll or refetch
keeps the last good data. Since 24 Dec 2026 Book a court, My bookings, Terms, the three Super admin
editors and the staff pages listed in error-handling.md show their error state only when there is
no data yet; Book a court, My bookings and the editors show a "Couldn't refresh" notice with Try
again (`couldntRefresh(query)`), and Today and the staff home show their own. Every one of these
pages uses the same pair (merged from three on 24 Dec 2026: `useLoadError` and `RetryButton` on the
staff pages, `useTryAgain` and its `TryAgainButton` on the student pages, `useRetry` and `KeepFocus`
on the editors):

- `useLoadFailure(query, key)` (`lib/useLoadFailure.ts`) says whether the load-error notice is up
  (`failed`) and with which `error`, and runs Try again (`tryAgain`, one request per key at a time;
  `trying`; `failedAgain` and `failures` for "Still couldn't…" and "Tried N times."). The notice is
  up from the moment the page sees its query fail with no data of its own, through any refetch
  (Try again, a poll, reconnect, the tab focused again, or a filter or page change showing the
  previous rows, `isPlaceholderData`), until data of its own comes in or `key` changes (the sport
  and day, the filter, page or input asked for), so a failure from before the page opened, or of
  another key, is not shown. "Still" means the last Try again for that key failed and nothing has
  happened since: it ends when the query comes right or fails another way (a later
  `errorUpdatedAt`). `noteRetry` counts a retry made elsewhere (an editor's Reload). Everything it
  remembers belongs to the key.
- `TryAgainButton` (`components/ui/TryAgainButton.tsx`, imported by its path) is the one Try again
  button. It takes the hook's result as `retry`, a `focusTarget` (the content it refreshed or the
  page heading; left out, the main content's h1), `loading` (the editors pass `isFetching`) and,
  on the staff pages, `failedText` for a status line beside it (the button keeps one shape with
  or without it, so it is never drawn anew). When the notice goes while the button has focus, or
  on `<body>` after its own tap worked (Safari and Firefox on a Mac do not focus a tapped button),
  focus moves to `focusTarget`; a notice that goes for another reason while a tap runs (another
  sport or day) leaves focus alone. When a try fails, focus stays on the button, and is put back
  on it only if the tap left it on `<body>`, never if the person moved it.
- The focus hand-off is in `components/ui/focusHandOff.ts` (`useHandFocusOn`, `handFocusOn`,
  `keepFocusOnPage`), shared with `KeepFocus` (`components/ui/KeepFocus.tsx`), which wraps the
  editors' other notices and the save bar (not around a `TryAgainButton`: the outer target would
  win). Focus moves only on the page the part was on: one that goes because the page changed
  (Back, a link) leaves focus to the next page, so Back keeps the scroll it put back. A target
  that will not take focus (hidden) gives way to the main content's h1. A target that was not
  focusable gets `tabindex="-1"` only until focus leaves it, also when it was removed while it
  had focus (no `blur` fires then), and keeps it while another window or app has focus.

| Data                                  | Interval | Where                                                       |
| ------------------------------------- | -------- | ----------------------------------------------------------- |
| Slot grid (`/slots`), selected sport only | 15 s | `useSlots` (`POLL_SLOTS_MS`)                                |
| Sport tile counts (`/slots/summary`)  | not polled; fresh for 60 s | `useSlotSummary` (`staleTime: 60_000`)            |
| Staff Home summary and the ID checks badge | 30 s (was 15 s) | `useStaffHomeSummary` (`POLL_STAFF_SUMMARY_MS`)   |
| Today board                           | 15 s (was 10 s) | `features/today/queries.ts` (`POLL_STAFF_LIVE_MS`)   |
| ID checks queue (waiting filter only) | 30 s     | `features/verifications/queries.ts` (`POLL_STAFF_QUEUE_MS`) |
| Waiting page (`GET /me`)              | 30 s     | `features/onboarding/queries.ts` (`PENDING_RECHECK_MS`)     |
| Email problems summary                | 60 s     | `features/audit/EmailProblems.tsx`                          |
| Service worker update check           | 30 min   | `pwa/` (ADR-015)                                            |

**Cutting requests (22 Dec 2026, [performance-budget.md](../../docs/07-operations/performance-budget.md#performance-and-cost-22-dec-2026)).**
The sport tiles on Book a court used to fire one `GET /slots` per sport to count free courts. They
now make one `GET /slots/summary?date=` (`getSlotSummary` in `lib/api/endpoints.ts`, `useSlotSummary`
in `lib/api/queries.ts`, key `queryKeys.slots.summary(date)`): about 13 requests to about 5 when the
page opens, and about 10 to about 2 when the day changes. The key sits under `slots`, so
`invalidateBookingData` refreshes the tiles after a booking or a cancel. The tile of the selected
sport reads its own polled grid instead, so the tile and the board never disagree. The mock is in
`mocks/handlers/booking.ts` (tests: `mocks/handlers/slotSummary.test.ts`, `SportTiles.test.tsx`).

**Images.** Every picture the app ships is WebP: sport photos at 480px (tiles, thumbnails, via
`srcset` in `SportPhoto`) and 952px (confirm sheet, "You're in!", the invite canvas), quality 78;
the sign-in hero at 1800px for desktop and a 790px portrait crop for phones through `<picture>`,
loaded with `fetchpriority="high"`; the official logos as lossless WebP (the small marks are inlined
by Vite). App and PWA icons stay PNG/SVG because Apple and the manifest need PNG.
`scripts/check-dist.mjs` fails the build if `dist/assets` holds a JPG, GIF, BMP or TIFF, or a PNG
that is not one of the icons `index.html` or the manifest names.

Query client defaults (`lib/queryClient.ts`): stale after 15 s; one retry for network and 5xx errors;
no retry for 4xx; mutations are never retried. `networkMode: 'always'` for queries and mutations
(23 Dec 2026): offline, a request fails at once with the network error, and `getErrorMessage` then
says `OFFLINE_MESSAGE` ("You're offline. Connect to the internet and try again.", `lib/api/errors.ts`).
TanStack's default paused them and ran them when the device came back online, so a booking a student
had given up on, or an Admin's approval, could go through minutes later unattended.
`refetchOnReconnect: true` is set on purpose (`networkMode: 'always'` turns it off by default), so
data that went stale while offline is fetched again when the device is back online.

Time: slot logic uses the server's clock (`server_time` in responses, the `useServerNow` hooks), not
the device clock. Display helpers are in `lib/time.ts` and use the `Asia/Kolkata` zone.

## 6. Features, folder by folder

Each folder under `src/features/` belongs to one page area. `queries.ts` holds that area's TanStack
Query hooks; `*Model.ts` and similar files hold plain functions with no React.

### 6.1 `auth`: sign-in (`/login`)

| File                     | What it does                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| `LoginPage.tsx`          | The sign-in page: the University Centre photo, the official Ahmedabad University logo, the Google button (or the mock sign-in when `auth` is mocked) and a help footer (Help Desk, the University's sports page, the privacy notice, "Install the app"). "Install the app" opens the browser's install dialog (Chrome, Edge, Samsung Internet) or the install popup's Add to Home Screen steps (iPhone, iPad); it is not shown where nothing can install the app (desktop Safari and Firefox), in the installed app, or once the browser knows the app is installed. See 6.12. While a toast shows (`--toast-space`), phones and tablets get a spacer at the end of the page; from lg the room is a spacer under the footer, and a spacer above the column grows by the same amount, so the column (the Google button) never moves; short of space both shrink alike and the column scrolls by the rest. The footer's touch padding applies below lg only (round 2 of the 25 Dec QA: it removed the room on an iPad held sideways). Round 3 (26 Dec): from lg `main` keeps its scrollbar's gutter (`scrollbar-gutter: stable`), so a classic scrollbar coming with a toast's room no longer narrows the column and makes Google draw its button again; `useColumnHeldWhereScrolled` keeps a 1 px marker (`data-scroll-keeper`, out of the flow) at the bottom of what is on screen, so a column scrolled while a toast was up is not pulled back when the toast goes; and `main`'s top padding shrinks below 624 px of height (`clamp(1rem, 100dvh - 36.5rem, 2.5rem)`), so 1024 x 600 fits with "Install the app" showing. |
| `GoogleSignInButton.tsx` | Loads Google's script and draws the button in a fixed 52px box at the column's width (at most 400px; redrawn after a resize or rotation settles, 200 ms). If the button has not drawn 8 s after the script was requested, or the script fails, `onLoadTimeout` and a **Try again** button (re-requests the script); `onRecovered` when it draws late or on retry. Keyboard focus ring on the wrapper (`has-[:focus-visible]`). `googleLocale.ts` holds the locale so `LoginPage` can preload the script without importing this lazy file. |
| `useGoogleSignIn.ts`     | Sends Google's token to `POST /auth/google`; maps errors (for example wrong domain) to sentences. |
| `DevSignIn.tsx`          | Developer form (`VITE_DEV_LOGIN=true`, dev server only). Sends a `test:` token that the API accepts only with `AUTH_TEST_MODE`. Never in production builds. |

### 6.2 `onboarding` and `terms`: first sign-in and status pages

| File                                                      | What it does                                                          |
| --------------------------------------------------------- | --------------------------------------------------------------------- |
| `PhotosPage.tsx`                                          | Front and back ID photo tiles, consent tick, retention line, submit. No under-18 wording (every user is an adult, 21 Dec 2026). |
| `IdPhotoTile.tsx`                                         | One photo picker with preview and error text. Shaped like the portrait University ID card (54 x 85.6 mm), so front and back sit side by side; while empty it shows a faint outline of that side. One `role="status"` stays mounted ("Front photo added."); after a pick focus goes to the tile's new button; the camera button and the 44px caption rows line up on both sides; no "Added" badge on a photo with an error (23 Dec 2026). The caption row wraps, so at 200% text on a 320 px phone "Back" and "Barcode side" no longer make the page scroll sideways (25 Dec 2026). |
| `PhotoTips.tsx`                                           | `PhotoTipsRow`: the "all four corners, readable, no glare" tips as a compact row above the tiles. |
| `PendingPage.tsx`, `RejectedPage.tsx`, `ReverifyPage.tsx` | The three status pages, each set as one formal notice from the Sports Office (`Notice.tsx`). |
| `Notice.tsx`                                              | The shared notice: `NoticeSheet` (white sheet, AU Red top rule, "Ahmedabad University · Sports Office" above a Playfair title), `NoticeRows` and `NoticeRow` (label and value rows), `NoticeQuote` (a quoted staff message). |
| `noticeCopy.ts`                                           | The Sports Office email and place the notices name, and the link style. |
| `ActionBar.tsx`                                           | The pinned bottom action bar of the photos page. Measures itself (ResizeObserver): the spacer and `html` `scroll-padding-bottom` follow its height, so an error scrolled into view lands above it; under 500px tall it is static, without the note (23 Dec 2026). |
| `imagePipeline.ts`                                        | Prepares a photo: refuse over 25 MB; refuse a JPEG cut off before its end marker (`jpegIsComplete`); convert HEIC to JPEG (dev builds only); compress to about 1 MB and 2000 px; final limit 5 MB; refuse under 400 px on the short side (`MIN_SHORT_SIDE_PX`, the API's `MIN_SHORT_SIDE_PIXELS`). In production HEIC goes up as it is and the server converts it, because the converter's worker needs `new Function`, which the Content-Security-Policy blocks. |
| `imageSize.ts`                                            | Reads image pixel size (split out so tests can stub it).              |
| `draft.ts`                                                | Keeps the picked photos in memory and, since 23 Dec 2026, in IndexedDB on this device (`au-sports-booking` / `onboarding-draft`), so a tab discarded while the camera is open keeps them: `restorePhotoDraft(userId)` returns them only for the same user, only in the tab that picked them (a `sessionStorage` marker, `onboarding-draft-tab`) and not older than `DRAFT_MAX_AGE_MS` (1 hour after the last pick; a day until the review of #354); another user's, another tab's or an older copy is deleted, and a timer deletes the copy when the hour is up. Cleared on submit, sign-out and session end. `setDraftStoreForTests` swaps the store. |
| `submitErrors.ts`                                         | Maps a failed `POST /me/onboarding` to what the page shows: the photo named by `details.side` (else the message, else both) with the server's own sentence. |
| `sentAt.ts`                                               | "Today, 10:42 AM" style text for when photos were sent.               |
| `queries.ts`                                              | `useSubmitOnboarding`, `useMeRecheck` (30 s re-check; toast when approved). |
| `terms/TermsPage.tsx`                                     | Shows the current rules as numbered clauses with "Last updated" (the date in the version), records agreement, then goes on to the next page (`?next=`). One tick agrees to the terms and the privacy notice ("I have read and agree to the terms and conditions and the privacy notice."); `POST /me/terms` sends `terms_version` and `privacy_version` (from `me.terms.privacy_current_version`). For a waiting or approved student, or staff, the heading says what changed (rules, privacy notice or both) with a "Read the privacy notice" link when the notice is owed; when only the notice changed the agree section is rendered above the rules (`first`), and when the rules changed too a line at the top links to `#accept-terms-title` (23 Dec 2026). A `400 INVALID_ONBOARDING` shows the server's sentence as text and reloads `GET /terms` and `GET /me`. `BackLink` above the title (fallback: the home page); none while a student cannot leave until they agree (`owesTerms`). 22 Dec 2026. A failed refresh keeps the rules and the tick; the error shows only when the rules never loaded, and its Try again uses `useLoadFailure` and `TryAgainButton` (24 Dec 2026; round 4: the error also stays while the rules load again by themselves). |

### 6.3 `booking`: Book a court (`/book`)

| File                         | What it does                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------- |
| `BookPage.tsx`               | The page: quota line, day strip, sport tiles, the courts x times board, confirm, success, `409 SLOT_FULL` handling, invite links. `readOnlyCopy(stage)` says why a student can't book yet. The Undo toast lasts `UNDO_TOAST_MS` (10 s); after Done focus goes to the booked cell (`pendingFocus` "done"), else the h1. Tablets (`useIsTabletUp`) get the rail under the board. Below 1024px the page uses the centred `max-w-2xl` column of My bookings and Profile; from 1024px the full width. A failed refresh keeps the board. A link that leaves from an open sheet or "You're in!" for another page replaces that sheet's history entry (`useBlocker`, `isSheetEntry`), so Back does not land on a second `/book`; the Book tab or wordmark on "You're in!" acts as Done; a link pressed while a sheet's entry is coming off waits until it is off (`sheetEntryGoingOff`) (24 Dec 2026). Try again uses `useLoadFailure` and `TryAgainButton`: times that failed stay as the error, never a skeleton or the last sport's or day's board (`slotsTry.failed`), also while they load again by themselves (round 4); `slotsTry` is keyed by sport and day (round 5). Undo in a toast inside a sheet keeps focus in that sheet; the booking toast's Undo (`undoFromToast`) moves focus as it is pressed, if focus was on Undo or `<body>`: to the court it frees (`focusCourtOf`), or once Book a court has gone, to that page's heading without scrolling. It does not use `returnFocus` (round 5). |
| `DayStrip.tsx`               | Seven day columns ("Today" or the weekday over the date); days outside the booking window are dimmed and say "not open yet". Each day is one `aria-label`; columns at least 2.75rem, the strip scrolls when narrower; the selected day uses `Highlight` in forced colours. |
| `SportTiles.tsx`             | Sport picker: a row of photo tiles (the University's facility photo, or the sport's mark), each with how many court-hours are free that day. Scrolls sideways on phones, wraps on desktop. Replaces `SportChips`. |
| `ScrollTrackBar.tsx`, `useScrollMore.ts` | `useScrollTrack` measures a sideways-scrolling row; `ScrollTrackBar` draws the slim AU Red track under it that shows there is more to swipe to (sport tiles and the board). |
| `CourtsTimesBoard.tsx`       | Courts as rows, hours as columns, one cell per slot with its state in words (Avl, Booked, Yours, Closed, Over; "Free" until ADR-022), on every screen size. Phones scroll it sideways with the court names pinned; hours that are over fold behind "Earlier". `BoardNote` explains closures under it. Replaces the phone hour list (`HourList`). One tab stop (roving tabindex): arrows, Home/End, Ctrl+Home/End, described by a hidden hint; from 768px "Scroll to earlier/later times" buttons beside the track and a right-edge fade while more hours are hidden (23 Dec 2026). From 768px the board reaches 10px left and 6px right past the column, so the rings of "Earlier" and the last hour are not clipped; the first hour has room for its ring beside the pinned names, and a focused cell is not lifted over them (24 Dec 2026). The scroller is `relative`, so it clips the screen-reader words in its cells and they never widen the page (24 Dec 2026). |
| `SlotCell.tsx`               | One time slot (wraps `SlotButton`) with the deep-link highlight; takes the board's `tabIndex` and `onFocus`. |
| `ConfirmBookingSheet.tsx`    | "Book this court?" sheet or dialog (`closeOnBack`). An always-mounted `role="status"` says "Booking…"; an error scrolls into view; the photo is hidden under 640px tall. "How many people are coming with you?" holds a whole number from 0 to `MAX_COMPANIONS` (50, `lib/api/types.ts`, the server's cap too; 25 Dec 2026). |
| `BookingSuccess.tsx`         | "You're in!" screen: the venue photo (hidden under 640px tall), the details, Invite friends, Add to calendar, Done, and "Undo booking until {time}" while `undoUntil` lasts. Back calls `onDone` (`useCloseOnBack`, taking over the confirm sheet's history entry). |
| `bookingCopy.ts`             | Wording for the confirm sheet and "You're in!": written-out days and the quota sentences. |
| `calendarFile.ts`            | "Add to calendar": an iCalendar file for one booking, built in the browser.       |
| `InviteFriendsButton.tsx`    | Opens the share card.                                                             |
| `invite.ts`, `inviteCard.ts` | Share through the browser share sheet, copy text, and draw the 1080 x 1350 PNG card on a canvas (with the University's logo). |
| `BookingRail.tsx`            | Desktop side rail (and tablets, under the board): "Your bookings {when}" for the day on screen and the colour key. |
| `QuotaCard.tsx`              | `QuotaLine` at the top of the page: per sport ("1 Badminton booking left today", "Badminton: limit reached for today") for the day on screen; hidden for a read-only student. |
| `NoticeBanner.tsx`           | Banner above the grid for errors and invite-link explanations. Dismiss with focus in it moves focus to the page heading (`focusAfterDismiss`). |
| `DetailList.tsx`             | Court, sport and time summary list. In `DetailRows` the "Change" link wraps under the value when both don't fit (`flex-wrap`). |
| `slotsReadOnly.ts`           | Context that makes the grid read-only for students who are not approved.          |
| `bookingUtils.ts`            | Wording, pre-computed times, quota lines, old invite links, self-cancel rules, free court-hours. |
| `hooks.ts`                   | `useServerNow` (server time plus elapsed), `useIsDesktop` (1024px), `useIsTabletUp` (640px). |

### 6.4 `my-bookings` and `profile`

| File                      | What it does                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------- |
| `MyBookingsPage.tsx`      | Upcoming and Past lists. Cancel is hidden when the cutoff has passed, with the reason. A failed refresh keeps the lists, with "Couldn't refresh your bookings. This list may be out of date." and **Try again** (24 Dec 2026; `useLoadFailure` and `TryAgainButton`, "Still couldn't" when it fails again; the error stays while the bookings load again by themselves, round 4). |
| `BookingCards.tsx`        | `UpcomingBookingCard`, `OfficeCancelledCard`, `PastBookingCard`.                       |
| `CancelPanel.tsx`         | Cancel confirmation inside the booking's row ("Keep it" has focus first); closes with a toast when the API says it can no longer be cancelled or staff or a block already cancelled it (`BOOKING_ALREADY_CANCELLED`); a repeat of the student's own cancel answers `200` and gets the usual "Your … booking is cancelled.". The buttons stack under a 17rem container width; `BookingCards` places it across the whole card (`Row`'s `after` slot, `col-span-2`). |
| `bookingDays.ts`          | Day headings ("Today, Saturday 19 December"), grouping by day, and the "Sports office, 18 Dec" sign-off from `cancelled_at`. |
| `CancelSpotSheet.tsx`     | Cancel confirmation as a sheet (`closeOnBack`); used by the Book page's desktop rail (`BookingRail`). |
| `profile/ProfilePage.tsx` | Account details, "How booking works" and where to get help (the University Centre Help Desk number and the Sports Office email). When the daily limit (`GET /me/quota/today`) fails to load, its line says "Couldn't load your daily booking limit." with Try again (F-10, 25 Dec 2026). |
| `profile/bookingRules.ts` | Builds the rule sentences from live settings, quota and sports; no hard-coded numbers. |

### 6.5 `staff-home` and `more`

| File                | What it does                                                          |
| ------------------- | --------------------------------------------------------------------- |
| `StaffHomePage.tsx` | Greeting, "Needs you now" cards, today's numbers, next hour's games. Since 25 Dec 2026 (200% text): "Right now" is a size container (`@container`), so the tiles take one column, two from 17rem and four from 37.5rem of room; the next hour's rows wrap (the court under the time, "Booked" under the court); the greeting breaks inside a word only when the word alone is wider than the screen. The tiles' list has a row gap as well as a column gap (`gap-y-3`, `md:gap-y-4`), so tiles one under another do not sit border on border (round 2 of the 25 Dec QA). |
| `TaskCard.tsx`      | One task: icon, one sentence, one button.                             |
| `StatTile.tsx`      | One number with a label and subtitle. Never wider than its column (`min-w-0`, `break-words`, 25 Dec 2026). A subgrid over three of the list's rows with its own gap 0, so the list's row gap falls only between tiles, never between a tile's label, number and subtitle. |
| `homeCopy.ts`       | Greeting by IST hour, "waited long", "starts in", court list wording. |
| `more/MorePage.tsx` | Mobile menu with one line under each item, plus Sign out.             |

### 6.6 `today`: Today board (`/admin/today`)

| File                     | What it does                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------- |
| `TodayPage.tsx`          | The page: sport chips, board or list, player search, booking panel.                 |
| `CourtsHoursBoard.tsx`   | Desktop grid, courts by hours, keyboard navigation (arrows, Home, End, Enter).      |
| `GameList.tsx`           | Phone list, one card per court for the chosen hour.                                 |
| `RosterView.tsx`         | Booking details panel: time line, who booked (name and email), then the booker's ID card, front and back side by side (portrait, with zoom), so staff at the court can check the player is the one who booked; then the cancel button. The ID card shows only to staff with `review_ids` and never for a staff member's own booking. |
| `PlayerSearch.tsx`       | Find a student by name among today's bookings.                                      |
| `CancelBookingSheet.tsx` | Cancel with a reason (5 to 500 visible characters; the student reads it in the email). |
| `useRosterActions.ts`    | Cancel action kept at page level so its toast survives the panel closing.           |
| `boardModel.ts`          | Pure helpers: columns, current hour, cell kind, reason validation.                  |
| `queries.ts`             | `useTodayBoard` (15 s poll, `POLL_STAFF_LIVE_MS`), `useServerNow`, `useOverrideBooking`. |

### 6.7 `verifications`: ID checks (`/admin/verifications`)

| File                        | What it does                                                                     |
| --------------------------- | -------------------------------------------------------------------------------- |
| `VerificationsPage.tsx`     | Desktop: list beside review panel (keys A approve, R reject, arrows to move, only while focus is in the panel). Phone: one waiting student at a time. Loading skeletons, a "Skip to the student under review" link, focus to the next student after a decision (the page heading when none is left), only when focus was lost (`focus.ts`, `focusWasLost`: on `<body>`, on an element that left the page, or on the page heading), list scroll kept on the phone. A decision that lands after the admin moved (a row, Previous or Next, a filter, a search, a page or Select several, counted in `moves`) leaves what they moved to (`stillOpen`, rounds 4 and 5); when no list of students could be loaded the subtitle says "Couldn't check who is waiting". In the waiting view the open student stays open until the approver moves away or decides (`shown`): off the current page they are read on their own (`GET /admin/users/{id}`, polled like the queue), and a student decided, deleted or gone meanwhile is said so in the panel (`gone`). |
| `QueueList.tsx`             | Search, status chips with counts, student rows.                                  |
| `ReviewPanel.tsx`           | One waiting student: name, both photos side by side (also on phones), access end date, Approve and Reject. The keys listen on the panel's own `<section>`; **A** commits after `shortcutUndo.ms` (5 s) behind an Undo toast, and flushes on unmount and, since 25 Dec 2026, on `pagehide` (a reload or a closed tab): then the `PATCH` starts at once with `keepalive` (`updateUserStatus(..., { keepalive: true })`), so the browser finishes it after the page has gone (F-03). Its decision bars carry `data-action-bar` (toasts rise above them). Approve and Reject send the `id_card_uploaded_at` of the photos first shown (`useSeenPhotos`), so photos sent again get `409 ID_PHOTOS_CHANGED` once before they can be decided on. Approve waits until both photos on screen have loaded, Reject until both have loaded or failed (`usePhotoStatuses`). |
| `RejectSheet.tsx`           | Reason (quick reasons fill the box with `reasonMessage(reason, allowReupload)`) and whether new photos are allowed; a 300-character counter. |
| `BulkDecisionPanel.tsx`     | "Select several": approve many at once. There is no bulk reject. A tick needs a photo that was drawn and keeps its upload time; new photos untick the student until the preview has shown the new front and back. |
| `ManagePanel.tsx`           | For students who are not waiting: change end date, revoke access (once the photos have loaded or failed), delete ID photos (Admins and Super admins). |
| `ExpiryLine.tsx`            | "Access lasts until ..." with a change option.                                   |
| `PreviousRejectionNote.tsx` | The earlier rejection reason for a student who re-applied.                       |
| `IdPhoto.tsx`               | One photo with loading, retry and zoom (`IdZoomSheet`, `IdThumb`). Frames are portrait, the shape of the University ID card (54 x 85.6 mm), and turn landscape once a landscape photo loads. Also used by the Today booking panel. The photo's focus ring is drawn inside its frame (`outline-offset: -3px`), because the frames clip anything outside (24 Dec 2026). |
| `photos.ts`                 | Photo URL helper (`?v=<id_card_uploaded_at>`, so photos sent again get a new URL), `usePreloadPhotos`, `useSeenPhotos` (the photo time a decision is about) and `usePhotoStatuses` (which photos have been drawn). |
| `verificationModel.ts`      | Filters, paging, search term (counted in code points like the API, at most `SEARCH_MAX_LENGTH` 100), reason texts (`reasonMessage`: the office sentence when new photos are not allowed), `shortcutUndo`, request params. |
| `useDebouncedValue.ts`      | 300 ms debounce for the search box.                                              |
| `queries.ts`                | `useUserList`, `useFilterCounts`, `useUpdateUserStatus`, `useUpdateVerification`, `useBulkApprove`, `useDeleteIdPhotos`. |

### 6.8 `blocks`: Block courts (`/admin/blocks`)

| File                                        | What it does                                                          |
| ------------------------------------------- | --------------------------------------------------------------------- |
| `BlocksPage.tsx`                            | "Coming up" cards; desktop side panel or phone wizard; edit sheet. "Show past blocks" says "We couldn't load past blocks" with Try again when the request fails (24 Dec 2026). When `GET /sports` fails, one notice, "We couldn't load the courts" with Try again, takes the form's place; with no open court, "There are no courts to block" (25 Dec 2026): with `manage_setup` (Super admin) it says courts are added in Sports & courts, a link; without it (Admin) it says to ask a Super admin to open one there (round 2 of the 25 Dec QA). |
| `NewBlockForm.tsx`                          | Desktop form: courts, when, reason, clash check, one button.          |
| `NewBlockWizard.tsx`                        | Phone version in three steps. Its AU Red bar is at least 56 px and grows with large text (`min-h-appbar`; the title wraps), like the other app bars (round 3 of the 25 Dec QA: at 200% "New block" spilled over the top of the screen and the progress bar). |
| `useNewBlock.ts`                            | Draft, clash check and save, shared by form and wizard.               |
| `CourtPicker.tsx`                           | Court chips per sport plus an "All" chip.                             |
| `WhenFields.tsx`, `whenErrors.ts`           | Time, first day, weekly repeat; error ids for the error summary.      |
| `ClashSummary.tsx`                          | Shows the clash preview (whose bookings would be cancelled). A check that failed on the server's side or got no answer (`checkCanRetry`) has **Try again** ("Still couldn't check."), and `useCheckAgainOnEdit` asks again after the next edit, the reason included; a refusal of the times has none (F-02, 25 Dec 2026). |
| `EditBlockForm.tsx`, `RemoveBlockSheet.tsx` | Change or remove one day or the whole series. Remove skips rows already removed (`404`) and removes the rest (`removalTargetsFor`, `useDeleteBlocks`); it says "This block was already removed." when this tap removed none, and "Part of this block is removed, but the rest is still blocked." when it stops part way (24 Dec 2026). `scopeOptions` gives each card its choices with the days each acts on: "Only {first day}"; "Every day in this series (N days)" for a series all on one card; and for a split series (`isSplit`: its days are on more than one card) "Every day on this card (N days)" when the card has several days and "The whole series (M days, including K on other cards)". `targetsFor` sends `series` only for "The whole series" or "Every day in this series", else the card's rows one by one, so a day moved on its own changes that day only unless the whole series is picked. Edit starts on `defaultEditChoice` (the card's own days), Remove on its first day, and Remove's button counts the days (round 5). An edit sent court by court that fails part way throws `PartialUpdateError` (`queries.ts`), and the form says "Only part of the block was changed" with the courts changed, not changed and perhaps changed (each with its day on a card of several days, round 4). A failed clash check stays failed while it is checked again by itself (`useLoadFailure`, keyed by the times checked, here and in `useNewBlock`). |
| `BlockCard.tsx`, `BlockPanel.tsx`           | Card and side-panel shell (the panel scrolls with the page; `PANEL_ACTIONS`: the Cancel / save row sticks to the bottom of the window, SAD-07). `useNewBlock` takes an optional `store` so `BlocksPage` keeps one new-block draft across the panel and the phone wizard. The panel's Escape closes it only when the key comes from inside it and nothing there used it (`defaultPrevented`), so Escape in "Remove this block?" (a portal) or in the account menu (which marks its Escape used) closes only that (round 5); `BlocksPage` keys the Edit panel by block, so closing it returns focus to that block's Edit (24 Dec 2026). |
| `blockModel.ts`                             | Draft, validation, API body, grouping and wording.                    |
| `hooks.ts`, `useIsDesktop.ts`               | Debounce, server time, block rules, court list, breakpoint.           |
| `queries.ts`                                | `useBlocks`, `useBlockPreview`, `useBlockUpdatePreview`, `useCreateBlock`, `useUpdateBlocks`, `useDeleteBlocks`. |

### 6.9 `staff`, `settings`, `sports`, `rules`: setup pages

| Folder     | Main files                                                                                                                        |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `staff`    | `StaffPage` (list), `AddStaffSheet`, `ChangeRoleSheet`, `RoleCards` (role picker), `RoleMatrix` ("what each role can do"), `SuperAdminConfirm`, `StaffRoleTag`, `roleCopy.ts`, `queries.ts` (`useStaff`, `useAddStaff`, `useUpdateStaffRole`, `useRemoveStaff`). |
| `settings` | `SettingsPage` (rules as sentences with inline selects; sends `based_on_updated_at`, shows the `409 SETTINGS_CHANGED` warning with **Reload the rules**, keeps the draft with `useSessionDraft`, leave guard; each edited rule keeps the value it started from, `from`, so a rule set back to it gives way to a colleague's newer value and is never sent, 24 Dec 2026; since round 5 a rule set back to where it started stays while `touchedOn`, the version showing at the last edit, is still showing, and gives way on Reload, a new version or a fresh page), Try again for the editor through `useLoadFailure` and `TryAgainButton` ("Trying again…", "Still couldn't…", focus to the heading when it works; a failed Reload counts, `noteRetry`; `keepFocusOnPage` from `components/ui/focusHandOff.ts` for Dismiss and Reload), `RuleParts.tsx` (`PillSelect`, `PillTime`, `PillNumber`, `RuleSentence`; errors and help linked by `aria-describedby`), `StickySaveBar.tsx` (message on its own row on phones; part of the page when the screen is under 500 px tall, e.g. 400% zoom; Save and Discard `aria-disabled` when off; wrapped in `KeepFocus`, `components/ui/KeepFocus.tsx`: a notice or bar that goes away while it has focus moves focus to the heading, never `<body>`, round 4), `settingsPatch.ts` (sends only changed keys), `validityMonths.ts` (`parseValidityMonths`: the renewal box accepts only a whole number 1–60). |
| `sports`   | `SportsPage` (one card per sport: court stepper, rename, close or reopen), `NameSheet` (add or rename), `ConfirmSheet` (warning with numbers before cancelling bookings; its button is `aria-disabled` while the check runs or has failed, with Try again), `sportsModel.ts` (name checks, wording), `queries.ts` (`useAdminSports`, `useChangePreview`, `useCreateSport`, `useUpdateSport`). |
| `rules`    | `RulesPage` (one rule per line, preview; publishing makes a new version; Publish and Discard `aria-disabled` when off, notices in `KeepFocus`, 24 Dec 2026; a draft typed back to its starting version while a newer one shows stays as typed until Reload, a new version or a fresh page, `touchedOn`, round 5), `rulesModel.ts` (text to list and back, validation), `queries.ts` (`useAdminTerms`, `usePublishTerms`). |
| `privacy`  | `PrivacyEditorPage` (`/admin/privacy`, Super admin only): see 6.11.                                                              |

### 6.10 `history` and `audit`

| File                                       | What it does                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------------ |
| `history/HistoryPage.tsx`                  | Filters (Status dropdown: Booked, Played, Cancelled), "Show more" paging, export download. A failed "Show more" keeps the rows shown and says it failed ("Still couldn't load more." the second time); a failed refresh keeps the table and the charts (24 Dec 2026). Try again that works moves focus to the first booking's student name (round 5; it was the table). The table's column names stick under the staff phone bar's real height (`--staff-appbar-height`, published by `StaffLayout`; 56px and the safe area until it is set) from md to lg, under the 64px top bar from lg (round 2 of the 25 Dec QA: at 200% text the bar covered them). Their `<thead>` carries `data-sticky-head`, so the page's scroll padding (`index.css`) also keeps their row (2.5rem + 2px) and keyboard focus moved back up the list stops below them (round 3). |
| `history/HistoryCharts.tsx`                | Three charts (bookings per month, use by court, busiest hours). Bars are drawn in HTML; each chart has a text summary and a real table. No chart library is installed. Its Try again moves focus to the charts' heading (24 Dec 2026). **Download stats CSV** and **Download stats Excel** save the server's file name, `ahmedabad-university-sports-usage-stats_<from>_<to>` (the fallback without a server name is `ahmedabad-university-sports-usage-stats.<ext>`; `au-sports-…` until 25 Dec 2026). |
| `history/chartData.ts`                     | Turns analytics numbers into chart series ("under 1%" for a court with bookings that rounds to 0; `peakHours` keeps ties).        |
| `history/dates.ts`                         | Plain date labels (display only).                                              |
| `history/queries.ts`                       | `useHistory`, `useAnalytics`, `downloadHistory`.                               |
| `audit/AuditPage.tsx`                      | Activity log with search and paging; "Download spreadsheet" (CSV) and "Download Excel" for the current filters, as on History. Try again on a failed load moves focus to the list's screen-reader heading "Changes" (24 Dec 2026). |
| `audit/queries.ts`                         | `downloadAuditLog` (`downloadAuditExport` in `lib/api/endpoints.ts`, then `saveFile`). |
| `audit/EmailProblems.tsx`                  | Failed or delayed emails, "Try again" on each failed email (Super admin; each row has its own retry, `FailedEmailRow`, so several can go at once; a retried row leaves the list and focus moves to the next email's "Try again", else the one before, else "See emails", else the page heading), last run of each daily job. |
| `audit/auditCopy.ts`, `audit/emailCopy.ts` | Plain-word labels for log actions, fields and email templates.                 |

### 6.11 `privacy` and `errors`

| File                            | What it does                                                                     |
| ------------------------------- | -------------------------------------------------------------------------------- |
| `privacy/PrivacyPage.tsx`       | `/privacy`, public. `BackLink` (fallback `/`) above the title "Privacy notice" and "Last updated <date>". Shows the text from `GET /privacy`; before the first publication (`body: null`), or if the call fails, it shows the built-in notice, so the page always has one. No `{{TO_CONFIRM}}` markers and no longer reads `VITE_PRIVACY_CONTACT_EMAIL`: the notice names its own contacts. |
| `privacy/PrivacyEditorPage.tsx` | `/admin/privacy`, Super admin only (`manage_setup`; nav item "Privacy notice" under "Manage"). Plain-text editor with a live "What everyone sees" preview, "Publish new version" after a confirm dialog, "Discard changes". Starts from the built-in notice before the first publication. Sends the version the draft was started on; on `409 PRIVACY_VERSION_CHANGED` it keeps the draft and offers "Reload the notice". Text equal to the current notice publishes nothing. Since 22 Dec 2026 a published notice asks everyone to agree again on `/terms`. Publish and Discard are `aria-disabled` when off, and its notices are in `KeepFocus` (24 Dec 2026). A draft typed back to its starting version while a newer one shows stays as typed until Reload, a new version or a fresh page (`touchedOn`, round 5). |
| `privacy/NoticeBody.tsx`        | Renders a notice written as plain text, never as HTML: a line starting `## ` is a heading, lines starting `- ` a bullet list, other lines paragraphs. Email addresses, `https://` links and the Help Desk number become links. |
| `privacy/defaultNotice.ts`      | The built-in notice (`DEFAULT_NOTICE`) and its date (`DEFAULT_NOTICE_UPDATED`): shown until a Super admin publishes, and the editor's starting text. Every user is an adult, so it has no section for under-18s. Keep it in step with `docs/07-operations/privacy-and-data.md`. |
| `privacy/queries.ts`            | `usePrivacyNotice` (`GET /privacy`), `useAdminPrivacy`, `usePublishPrivacy` (refreshes the public notice and the Activity log). |
| `errors/NotFoundPage.tsx`       | 404 page ("We can't find that page", tab title "Page not found").                 |
| `errors/RouteErrorBoundary.tsx` | Shows router errors, failed lazy imports and render errors: "You're offline" when the device is offline (a page never opened is not kept by the worker), "This page couldn't load" for a failed lazy file, else "Something went wrong". Each has an h1 and a tab title. |
| `errors/ErrorPageLayout.tsx`    | The shared layout of those pages (Playfair title, "Ahmedabad University · Sports" eyebrow, safe-area top). |

### 6.12 `install`: the "Install the app" popup

A small rounded card at the bottom of the screen, 4 seconds after the page opens (22 Dec 2026,
modelled on naknav.in; made small and moved to the bottom on 23 Dec 2026): on phones 12px in from
the sides and 12px above the bottom edge, or 12px above the bottom tabs on the student and staff
homes (`--toast-offset`, as the toasts); the bottom corner, 360px wide, from md. Owner's rules:
never for people using the installed app; in the browser, on `/login` every visit and once per
browser session on the first home page after sign-in (`/book`, or `/admin` for staff). Mounted
once by `RootLayout`; it decides itself where it may show. While it shows, the card sets
`--install-card-space` on `<html>` (its height, its gap to the bottom and 12px): `LoginPage` ends its
scroll area with a spacer that tall (and scroll padding) below lg, its `<main>` growing with its
content (`grow shrink-0`), and `StudentLayout`, `StaffLayout` and the dev `PersonaSwitcher` keep
clear of it (`max()` with their usual bottom spacing). Since 25 Dec 2026 (LB-1), shown by itself
the card never covers a page's primary action: the page marks it with
`data-install-card-keep-clear` (`KEEP_CLEAR_ATTRIBUTE`; `LoginPage` marks the slot of Google's
button), and where the card would cover it, at any scroll position, it does not show by itself or
steps aside for the visit (`onCovers`). Asked for ("Install the app"), it always opens and stays;
if its code failed to load earlier, the tap tries once more (25 Dec 2026).

| File                    | What it does                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `installPrompt.ts`      | Keeps the browser's `beforeinstallprompt` event (imported early by `main.tsx`, before any page loads) and `appinstalled`. `promptInstall()` opens the browser's install dialog from the tap (the event works once; a second tap gets `unavailable`; a rejected `prompt()` never throws). `useInstallPrompt`, `useInstallGuide`, `requestInstallSheet` (the sign-in footer on an iPhone). `useAppInstalled`: running installed, an install reported or remembered, or `checkInstalledRelatedApps()` (`navigator.getInstalledRelatedApps()` on Chrome and Edge; the manifest lists the app itself under `related_applications`). A new `beforeinstallprompt` forgets a remembered install. `markInstallCardUnavailable` and `isInstallCardUnavailable` (25 Dec 2026, FRONTEND-15): the card's code could not load, so the card is not tried again by itself for the rest of the page's life. Both are kept in the store's state (`cardUnavailable`), with `cardAttempt`, the number of the current try at loading the card's code. `requestInstallSheet` while `cardUnavailable` is set clears it and starts the next try (QA 25 Dec 2026: the tap did nothing). `noteInstallCardLoadFailed(attempt)` records, outside the store's state, that a try's load failed; `InstallSheet` calls it the moment the load fails, also when no page shows the card by then (no error boundary to catch it), and `requestInstallSheet` then starts the next try too (round 2 of the 25 Dec QA: the tap reused the dead load and said at once that it could not load). Recording it shows nothing. `loadInstallCardAfreshForTests` (tests only): the next card loads its code afresh, as on a new page. |
| `keepClear.ts`          | `KEEP_CLEAR_ATTRIBUTE` (`data-install-card-keep-clear`), `boxAtTop` (an element's box with every scrolling box around it at 0), `wouldCover` (a card fixed to the bottom covers the action unless the action ends above the space the card keeps free, or the two sit side by side) and `coversKeepClear` (any marked action that is drawn). Scrolling only moves the page up, so measuring with the page at the top covers every scroll position (LB-1, 25 Dec 2026). |
| `platform.ts`           | `detectPlatform` (iOS incl. iPadOS with a Mac user agent and touch, Android, desktop; Safari, Chrome, Edge, Firefox, Samsung Internet, Opera, in-app browsers such as Instagram, Facebook, WhatsApp and Android WebViews) from words in the user agent, never version numbers. `installGuideFor` picks the written steps; `isRunningInstalled` (display-mode standalone, fullscreen, minimal-ui or window-controls-overlay, `navigator.standalone`, an `android-app://` referrer). |
| `installMemory.ts`      | `localStorage` `install-app-installed` ("1": the app is installed, so the browser stops asking) and `sessionStorage` `install-prompt-shown-this-session` ("1": shown once after sign-in). Memory for the visit when storage is blocked or full; only "1" counts. iOS limitation: a home-screen app's storage is separate from Safari's, so Safari cannot know. |
| `InstallSheet.tsx`      | When to show it: on `/login` every visit (the ✕ hides it until the page is opened again) and once per browser session on `/book` or `/admin`; never on other pages, never in the installed app or once installed is known, after the 4 s delay, not while a modal sheet is open (`[aria-modal="true"]`, for example booking a court) and not while a toast is on screen (`useToastsShowing`, for example "A new version of the app is ready"). It steps aside and comes back when those close. Its state is keyed to the page, so each visit to a page starts afresh. Shown by itself, it passes the panel `onCovers`, which steps it aside for the visit (`steppedAside`; it does not come back); asked for, it passes none. After sign-in the session's one ask is used up only once the panel has really appeared (`onShown`). `PanelBoundary` catches a panel whose lazy code fails to load: the page carries on without the card, never the root error page, and `markInstallCardUnavailable` stops a new try (FRONTEND-15). Since 25 Dec 2026 the code loads once per try (`cardAttempt`; one `PanelBoundary` per try, keyed to it): a failed load stays failed, so a new try loads the file afresh, and within a try a card that has loaded shows at once on the next page. A load that fails is recorded at once (`noteInstallCardLoadFailed`), card on screen or not, so the next "Install the app" is a new try. A card that shows by itself never tries again. When a try that "Install the app" started fails, it shows the toast "Couldn't load the install steps. Check your connection and try again." (`INSTALL_CARD_FAILED_TEXT`; one toast however often it is tapped, kept until dismissed); the toast is dismissed when the card loads. |
| `loadInstallSheetPanel.ts` | `loadInstallSheetPanel()`: the dynamic `import('./InstallSheetPanel')` for the card's code. A module of its own so tests can make the load fail and then work (25 Dec 2026). |
| `InstallSheetPanel.tsx` | The card, lazy-loaded only when it shows: fixed at the bottom, 28px corners, a hairline border and a soft shadow, a pill Install button (it sets `--radius-au` for the Buttons inside), no app icon. "Install the app" and one 13px line. Browsers with the install API: "Book faster from your home screen.", **Install** and a round ✕ ("Close", 44px) on the same row, about 74px tall. Otherwise one line with inline icons and at most one short hint, and the ✕ (about 94px). The card is a CSS size container (`@container`): narrower than 18rem (320px at 130% text, 200% text) Install takes a row of its own under the text. Variants: Safari on iPhone and iPad ("Tap Share, then Add to Home Screen." and "No Share button? Tap ··· first."), Chrome and Edge on iOS (Share in the address bar), Firefox, Opera and in-app browsers on iOS (open the page in Safari), in-app browsers on Android (open it in Chrome), Firefox on Android (menu, Install, Add automatically). `useReservedSpace` writes `--install-card-space` (layout sizes, so the slide-in does not change it; `ResizeObserver` and window resizes) and removes it on close; since 25 Dec 2026 it also watches each marked primary action and every box around it, and a `MutationObserver` catches an action added or marked after the card (the sign-in page can render behind a slow `GET /me`, FRONTEND-0). Each measurement runs `coversKeepClear`; a card shown by itself that would cover the action calls `onCovers`, inside `flushSync` when the check came from the browser (an observer or `resize`), so it is gone before the next paint (FRONTEND-2). A non-modal dialog (`aria-modal="false"`): shown by itself it takes no focus; asked for with "Install the app" in the sign-in footer it takes focus (`takeFocus`, 24 Dec 2026). Escape closes it; if focus was inside, it goes back to where it came from (the footer button, which focuses itself as it is pressed, so also after a tap in Safari), else to the page heading, without scrolling (24 Dec 2026); safe-area aware, logical sides (mirrors right to left), scrolls inside itself at 200% text. |

Tests: `src/features/install/*.test.ts(x)` (user-agent table, standalone, the memory with blocked
and full storage, the manifest, the store, the popup on each platform and page, an attacks file)
and `installSheet.integration.test.tsx` (the whole app); `e2e/install-popup.spec.ts` in a real
Chromium and WebKit, and `e2e/install-footer-focus.spec.ts` (WebKit: the card asked for from the
footer takes focus and gives it back). Since 25 Dec 2026: `keepClear.test.ts`,
`InstallSheet.keepClear.test.tsx` (sideways, 200% text, a button below the screen, turning the
phone, larger text, a button that turns up after the card, gone before the browser paints) and
`InstallSheet.chunkFails.test.tsx` (the card's code fails to load), `InstallSheet.retry.test.tsx`
(each tap on "Install the app" tries again; the message when it still fails, gone once the card
loads); `e2e/install-keep-clear.spec.ts`
(the card never covers the marked slot at any scroll position, at 734 x 343 to 1280 x 800, 130% and
200% text, turning the phone), `e2e/install-login-footer-room.spec.ts` (WebKit: the footer scrolls
clear of the card) and `e2e/install-card-retry.spec.ts` (WebKit, `pnpm e2e:mocks` only: the app's
mock worker refuses the card's file as an offline browser would, and a tap loads it afresh). Other Playwright specs start as a visitor who already has the app
(`e2e/helpers/test.ts`), so the popup never covers what they click.

## 7. Shared code

### `src/components`

| File                                 | What it does                                                            |
| ------------------------------------ | ----------------------------------------------------------------------- |
| `FullPageError.tsx`                  | Whole-page error with a retry button. When the server never answered (status 0: offline, a dropped connection, a timeout) it also retries once on each `online` event (F-08, 25 Dec 2026); an error the server answered waits for Try again. |
| `NoAccess.tsx`                       | "You don't have access to this page".                                   |
| `RoleTag.tsx`, `StaffBookingTag.tsx` | Role tag; "Staff" tag on a staff member's own booking.                  |
| `BackLink.tsx`                       | "Back" for `/terms` and `/privacy` (22 Dec 2026): a real link to `fallback` that goes back in history instead when the person came from another page of the app (navigation `PUSH`, or `history.state.idx > 0`); a modified click (new tab) keeps the link. |
| `PagePlaceholder.tsx`                | Placeholder body for a page not built yet.                              |
| `brand/Wordmark.tsx`                 | Ahmedabad University's official logo as an image (`assets/brand/au-logo*.webp`, or the mark alone, `au-mark*.webp`, in `compact` bars), full colour on light bars and the white "reverse" logo on AU Red bars. Alt text "Ahmedabad University"; never shortened to "AU". `WORDMARK_TEXT` is "Ahmedabad University Sports Booking". |
| `brand/SportMark.tsx`                | A sport's initials on a small plaque (outline, filled or grey); decorative.   |
| `brand/SportPhoto.tsx`               | The University's photo of a sport, cropped around the play and lightly graded; decorative (`alt=""`), nothing for a sport without a photo. Used by the sport tiles, the confirm sheet, "You're in!" and My bookings. |
| `brand/sportMeta.ts`                 | Per-sport lookup by name: initials, where it is played, photo and caption, and the sign-in page's campus photo. |

### `src/components/ui` (the UI kit)

Import from `@/components/ui`. Components: `Avatar`, `Banner`, `Button` and `ButtonLink`, `Card`,
`Checkbox`, `Chip`, `ConfirmDialog`, `EmptyState`, `ErrorSummary`, `Field` with `Input`, `Select` and
`Textarea`, `IconButton`, `PageHeader`, `ProgressBar`, `Radio` and `RadioCard`, `Segmented`, `Sheet`
(bottom sheet on phones, dialog on larger screens), `Skeleton`, `SlotButton`, `Spinner` and
`FullPageSpinner`, `Stepper`, `Tag`, `Toggle`, `VisuallyHidden`, and toasts (`ToastProvider`,
`useToast`; they sit above the bottom tabs only where tabs are shown: `BottomTabs` carries
`data-bottom-tabs` and `index.css` sets `--toast-offset` from it; a staff decision bar carries
`data-action-bar`, which lifts them above it too, `--toast-offset-lg` on desktop; `--toast-lift` is the stack's whole distance from the bottom, which `useToastSpace` adds to the stack's height; on a screen 500px tall or less, staff pages (`data-staff-shell` on `StaffLayout`) put them on the bottom edge, because there the tabs and decision bars scroll with the page (24 Dec 2026); while a `Sheet` is open the toasts render inside it, in a slot just above its footer, through `toast/toastHost.ts`, keeping the time they had left; the page's two live regions stay in the page meanwhile (empty), and every open sheet keeps its own, also under another sheet, so a toast shown as a sheet closes (also the top one of stacked sheets) is read out where it lands, and a toast moved into or out of a sheet is not read out again (24 Dec 2026); a toast shown the moment a sheet opens waits `REGION_READY_MS` (100 ms) for that sheet's regions; a toast's **Dismiss message** puts focus back on the control it came from (in the same sheet), else the sheet, else the page heading; `toast/useToastsShowing.ts` says whether any toast is on screen, so the install popup waits). `Sheet` (native variant) scrolls the photo, title and details in one focusable region with the footer always on screen, and keeps clear of the notch and home indicator (`env(safe-area-inset-*)`; with no footer, a bottom inset below the toast slot keeps the last line and a toast clear of it, 24 Dec 2026); `closeOnBack` (student sheets) adds a history entry so Back closes it (`useCloseOnBack.ts`); a Back the sheet refuses (a booking or cancel on its way) keeps the entry, two entries closing at once both come off, and `isSheetEntry()` lets Book a court replace the entry when a tab or link leaves from a sheet (24 Dec 2026); the module steps back off any marked entry that no open sheet holds, as the page starts and on every `popstate`: entries an earlier page load left (after a reload) and, since round 4, a closed sheet's entry that Forward lands on (they stay as Forward entries); `sheetEntryGoingOff()` says an entry is on its way off (its sheet has just closed, or a Back to take it off is on its way), and only then does a link wait for it. Helpers: `buttonClasses`, `slotStatus` (what a slot looks like), `useFocusTrap` (on close, focus goes back to the opener; if it is gone, was `<body>` or cannot take focus, to the sheet still open underneath, else the page heading; the opener is the control last clicked or tapped if focus has not moved since, because Safari and Firefox on a Mac do not focus a tapped button; every return uses `preventScroll`, so the page does not jump, 24 Dec 2026), `TryAgainButton` (`TryAgainButton.tsx`, imported by its path: every page's Try again, with `useLoadFailure`; given `failedText` it says that beside it when it fails again, then "Tried N times." (the staff pages pass "Still couldn't load.", Today and the staff home "Still couldn't refresh."); it hands focus on when its notice goes), `KeepFocus` and `focusHandOff.ts` (the same hand-off for other parts that can go away while they have focus; a target made focusable loses `tabindex` again once focus leaves it), and
`SurfaceContext` / `useSurface` (`'native'` gives `Banner`, `EmptyState` and `Skeleton` the AU Native
look; the student and staff shells both provide it).
The kit's rules: every icon-only button has a label, tap targets are at least 44 px, colour is never
the only cue. Since 25 Dec 2026 (200% text on a 320 px phone): `PageHeader`'s title breaks a long
word rather than widen the page (`wrap-anywhere`), and every `Skeleton` block is at most its
column's width (`max-w-full`; a `w-40` placeholder had made the loading Book page 360 px wide).
`Button` with `loading` stays focusable (`aria-disabled` and `aria-busy`, never the
`disabled` attribute, so focus is not thrown to `<body>`) and ignores clicks and form submits; a
button that passes `loading` at all also ignores a second tap until `loading` has come on and gone
off, or for `LATCH_MS` (300 ms) if it never comes on, or until a field is edited, or until it
renders again with `loading` off a task after the tap (a reply so fast that `loading` never
showed; "try again" works at once) (raters, 22 Dec 2026: a double tap sent writes twice). `RadioCard` draws its check only on the chosen card.

### `src/layouts`

| File                                       | What it does                                                                        |
| ------------------------------------------ | ----------------------------------------------------------------------------------- |
| `RootLayout.tsx`                           | Wraps every route: `SessionProvider`, page title, skip link, route announcer, scroll restoration, the install popup (6.12), the room pages keep under toasts (`useToastSpace`), dev persona switcher. |
| `useToastSpace.ts`                         | While a toast shows outside a sheet, writes `--toast-space` on `<html>` (from the top of the highest toast to the bottom of the screen, plus 12px; removed when none shows), as the install card writes `--install-card-space`. Since round 2 of the 25 Dec QA it measures only the stack's height and writes `calc(<height>px + var(--toast-lift) + 12px)`: `--toast-lift` (`index.css`, the same as `ToastProvider`'s `bottom` and `lg:bottom`) follows `--toast-offset`, so when bottom tabs or a decision bar come or go and the stack moves without changing size, the room follows with nothing measured again (it was 64 px short on Book a court after signing in with a toast up). `LoginPage` and the onboarding, student and staff layouts pad their ends by it, so every link can be scrolled clear of a toast (F-10, 25 Dec 2026). |
| `StudentLayout.tsx`                        | Student shell: app bar and bottom tabs on phones, top bar with links on desktop. Staff who book use it too. Its bar (staff on every width, students from lg) publishes its height on `<html>` as `--student-appbar-height` (`STUDENT_APPBAR_HEIGHT`, with `usePublishedHeight`; removed while it is not drawn and when the layout goes), so the page's `scroll-padding-top` follows it as it grows with the text (round 4 of the 25 Dec QA, 26 Dec 2026: the bar was 89 px at 200% text on a 390 px phone, the padding still assumed 56 px and a focused control's ring sat under the bar). |
| `usePublishedHeight.ts`                    | `usePublishedHeight(ref, name)`: keeps an element's real height on `<html>` as the custom property `name` (a ResizeObserver, and the window resize for a bar a media query hides or shows); removed while it has no height and on unmount. The one way the layouts publish their bars' heights (`StaffLayout`, `StudentLayout`). |
| `OnboardingLayout.tsx`                     | Shell for onboarding, status pages and `/terms`: title bar, step progress, back button. |
| `StaffLayout.tsx`                          | Staff shell in the AU Native look: AU Red top bar with the logo and role tag, and a permission-filtered sidebar in three groups (desktop); AU Red app bar with the University's mark and bottom tabs (phone). The sidebar scrolls with CSS scroll shadows (`SCROLL_SHADOWS`) and keeps the current page in view; side padding uses `max(…, env(safe-area-inset-*))`; the app bar and tabs are static below 500 px of height. The phone bar draws the mark (2rem) in a 2.75rem home link; the page title wraps instead of being cut off and, when less than 8rem would be left for it (a size container in rem: under 21rem of bar with the "Super admin" tag, 18.75rem with "Admin", 13.5rem below 360px where the tag is hidden), takes a row of its own under the mark and the tag (`OWN_ROW`, `ROLE_FIRST_ROW`). The tag is hidden where it cannot sit beside the mark (`ROLE_FITS`: under 11.75rem of bar for "Super admin", 10rem for "Admin"; round 3: 200% text on a 360 to 374 px phone made the bar three rows). The bar publishes its height on `<html>` as `--staff-appbar-height` (`STAFF_APPBAR_HEIGHT`, with `usePublishedHeight`; removed while it is not drawn and when the layout goes), used by History's sticky column names and the page's `scroll-padding-top` (round 2 of the 25 Dec QA). |
| `staffNav.ts`, `studentNav.ts`             | Navigation items, groups and mobile tabs.                                           |
| `routeHandle.ts`                           | The `RouteHandle` type and `useRouteHandle()`.                                      |
| `components/BottomTabs`, `SkipLink`, `RouteAnnouncer`, `UserMenu` | Bottom tab bar (a tab's optional `match` paths make it the current section there: staff "More" on History, Activity log…); skip-to-content link; screen-reader route announcements; desktop account menu (its Escape listener runs in the capture phase and marks the key used, so it closes only the menu, 24 Dec 2026). |

### `src/lib`

| File                                       | What it does                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------- |
| `env.ts`                                   | Typed build-time env (section 9); `parseMockAreas`, `parsePlainEmail`.                |
| `constants.ts`                             | Polling intervals, the 3-minute self-cancel grace, the allowed email domain.          |
| `time.ts`                                  | IST date and time helpers and formatters.                                             |
| `text.ts`, `names.ts`                      | Clean and check typed text the way the API does (invisible and direction characters, lengths). |
| `queryClient.ts`                           | Query client defaults.                                                                |
| `polling.ts`                               | `pollWhileOnline`, `usePollWhileOnline`, `useOnline`: every `refetchInterval` goes through them, so nothing polls while the device is offline (23 Dec 2026). |
| `api/sessionHint.ts`                       | `hasSessionHint()`: the production app asks `GET /me` on load only with the `csrf_token` cookie or the `au-sports:signed-in` flag (`rememberSignedIn`, kept by `SessionProvider`); see auth.md. |
| `useDocumentTitle.ts`                      | Names the browser tab (`fullTitle`, `APP_NAME`).                                      |
| `renewal.ts`                               | "Renews every N months" wording from the `verification_validity_months` setting.      |
| `cancellationReason.ts`                    | Words for why a booking was cancelled, for students and for staff.                    |
| `deletedUser.ts`                           | Shows "Deleted user" for anonymised accounts.                                         |
| `staffBooking.ts`                          | The "Staff" label for staff members' own bookings.                                    |
| `saveFile.ts`                              | Saves a downloaded file (History and Activity log spreadsheets) with the server's filename. |
| `cspNonce.ts`                              | Reads the CSP nonce that nginx writes into `index.html`.                              |
| `useMediaQuery.ts`, `cn.ts`, `initials.ts` | Breakpoint hook (desktop is 1024 px and up), class joiner, avatar initials.           |
| `useSingleFlight.ts`                       | `run(start)` guard for a write: a ref set before `mutate`, released by `done` or when `isPending` goes false, so a double tap sends one request (raters, 22 Dec 2026). |
| `useLoadFailure.ts`                        | The one hook behind every Try again on a load that failed (staff pages, Book a court, My bookings, Terms, the three Super admin editors; it replaced `useLoadError`, `useTryAgain` and `useRetry`, 24 Dec 2026). `failed` and `error`: the load-error notice is up from the moment the page sees the query fail with no data of its own, and kept while it loads again (its Try again, a poll, reconnect, the tab focused again, or a filter or page change showing the previous rows, `isPlaceholderData`), so it is not swapped for a skeleton or old rows, until data of its own comes in or `key` (the sport and day, the filter, page or input asked for) changes; a failure from before the page opened, or of another key, is not shown (round 5). `tryAgain` (one request per key at a time), `trying`, `failedAgain` and `failures`: "still" while the last Try again for the key failed and nothing has happened since (it came right, or a later `errorUpdatedAt`); `noteRetry` counts a retry made elsewhere. Pair it with `components/ui/TryAgainButton.tsx`. Block courts uses its `error` for a failed clash check too. |
| `useSessionDraft.ts`                       | An unsaved draft kept in `sessionStorage` (`au-draft:<key>`) per user, so a session that ends mid-edit (or a reload) does not lose it; `restored` says it came back. A `worthKeeping` check (24 Dec 2026): a draft that changes nothing stays on screen but is not kept, and one found in storage that changes nothing is neither restored nor left there. |
| `src/components/UnsavedChangesGuard.tsx` (not in `lib`) | Leave guard for editors: `useBlocker` on a route change by a link or Back (not a `replace` redirect such as `/login` or going home after a `403 FORBIDDEN_ROLE`) and `beforeunload`, with "Leave without saving?" / **Keep editing**. Booking rules, Rules & regulations and the privacy editor use it. `holdLinks={false}` (an editor that could not load while a kept draft waits): only closing or reloading the tab asks. |

### Styles

`src/styles/index.css` defines the Tailwind theme. The default palette is switched off; only the brand
and status tokens exist (AU red `#801214`, gold, charcoal, grey tones, green, amber, danger, blue and
the slot colours). The student and staff shells (`.student-shell`, `.staff-shell`) share a warm paper
ground (`paper`, `#faf8f5`) and 6 px corners (`rounded-au`). Fonts: Playfair Display for page titles
and greetings, Source Sans 3 for the rest; `font-au-body` is used on the reading pages and, since
23 Dec 2026, is the body font itself (`--font-au-body: var(--font-sans)`; it was Roboto 400, loaded
only there, from 21 to 23 Dec 2026).
The focus ring (3 px blue, 2 px offset) is set once in `index.css` on `:focus-visible`. Since
25 Dec 2026 (F-10) one more rule draws the same ring on `:focus-within` for every native `date`,
`time`, `datetime-local`, `month` and `week` input: while some of their parts have focus (Chrome's
AM/PM, a date's calendar button) the field matches neither `:focus` nor `:focus-visible`. Pages add
no ring of their own; the per-page `NATIVE_FIELD_FOCUS` and `DATE_FOCUS` classes were removed.
`src/styles/nativeFieldFocus.test.ts` keeps it that way.
The page's `scroll-padding-top` (WCAG 2.4.11) is `--top-bar-height` plus 1em: the app bar's real
height while it is drawn, as the layout publishes it (the staff phone bar's `--staff-appbar-height`
or the student bar's `--student-appbar-height`, round 4; one layout is drawn at a time), else 56 px,
and from lg the 4rem desktop bars and the student bar's 1 px rule; on a page with History's sticky column names
(`data-sticky-head`, from md) their 2.5rem + 2px row is added. The sizes on `<html>` are in em, not
rem: WebKit counts rem there at the browser's 16 px whatever the page's text size (round 3 of the
25 Dec QA). `src/styles/appbarScrollPadding.test.ts` checks the rules.
`src/styles/contrast.test.ts` checks the token pairs for contrast.

## 8. Mock mode

The mock backend is MSW (Mock Service Worker), running in the browser. It serves the API's shapes from
an in-memory database, so screens work without the API.

### Turning it on

| Command          | Env file loaded    | Result                                                                    |
| ---------------- | ------------------ | ------------------------------------------------------------------------- |
| `pnpm dev:mocks` | `.env.mocks`       | Every area mocked.                                                        |
| `pnpm dev:api`   | `.env.api`         | No mocks; `/api` is proxied to `API_PROXY_TARGET` (default `http://localhost:8000`). |
| `pnpm dev`       | `.env.development` | `VITE_USE_MOCKS=true` but `VITE_MOCK_AREAS` is empty, so no area is mocked (section 14). |

`main.tsx` starts the worker only when `import.meta.env.DEV` is true, `VITE_USE_MOCKS` is `true` and
at least one area is listed.

### Areas

`VITE_MOCK_AREAS` is a comma-separated list. Unset means all areas; empty means none; unknown names
are ignored; names are case-sensitive. A request whose path belongs to a listed area is answered by
the mock after 300 ms of fake latency (0 in tests). Any other `/api/v1` request passes through to the
real API, so mock and real can be mixed. The path patterns are in `src/mocks/areas.ts`.

| Area             | Paths (relative to `/api/v1`)                                                                    |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `auth`           | `/auth/*`, `/me`, `/health`                                                                      |
| `onboarding`     | `/me/onboarding`, `/terms`, `/me/terms`, `/privacy`                                              |
| `booking`        | `/sports`, `/slots`, `/bookings`                                                                 |
| `myBookings`     | `/bookings/{id}/...`, `/me/bookings`, `/me/quota/*`                                              |
| `staffToday`     | `/admin/home`, `/admin/bookings/today`, `/admin/bookings/roster`, `/admin/bookings/{id}/override` |
| `idChecks`       | `/admin/users`, `/admin/users/{id}`, `.../status`, `.../id-card/{side}`                          |
| `idCheckTools`   | `/admin/users/{id}/verification`, `/admin/users/{id}/id-card`                                    |
| `staffSetup`     | `/admin/blocks*`, `/admin/staff*`, `/admin/sports*`, `/admin/terms*`, `/admin/privacy*`, `/admin/settings` |
| `staffReports`   | `/admin/bookings/history`, `/admin/audit-logs`, `/admin/email-outbox*`                           |
| `staffAnalytics` | `/admin/analytics`                                                                               |

### Persona switcher and clock

With the `auth` area mocked, a "Mock persona" button appears (`src/dev/PersonaSwitcher.tsx`). It
changes who `GET /me` returns, resets cached data and goes to that persona's home.

Personas (`src/mocks/personas.ts`): New student (not onboarded), Student waiting, Student photos
rejected, Student new rules (terms), Student approved, Student access expired, Super admin, Admin,
Signed out. The choice is kept in `localStorage` (`au-mock-persona`). The mock "Sign in with Google"
signs in as the last persona used.

The mock server clock starts at 2:20 PM IST on every page load and then runs in real time. The persona
menu can set other times (kept in `localStorage`, `au-mock-clock`). A "race" toggle makes the next
last-spot booking fail with `SLOT_FULL`.

### Mock code

| File                                  | What it does                                                                |
| ------------------------------------- | --------------------------------------------------------------------------- |
| `mocks/db.ts`                         | In-memory database seed (today, sample sports and courts, students, staff). Rebuilt on every page load. |
| `mocks/rules.ts`                      | The booking rules and database-row-to-API mappers the handlers share.       |
| `mocks/handlers/*.ts`                 | `auth`, `student`, `booking`, `staffOps`, `staffAdmin` (also `/privacy` and `/admin/privacy`, with the same `409` and length rules as the API), `staffSports`, `staffHistory`, `staffEmail`, plus `adminGuard.ts` and `index.ts` (handler order, latency, and a `501 NOT_IMPLEMENTED` catch-all so gaps are obvious). |
| `mocks/areas.ts`                      | Area path patterns and handler filtering.                                   |
| `mocks/personas.ts`, `mocks/clock.ts` | Persona and clock storage.                                                  |
| `mocks/terms.ts`                      | Copy of the backend's terms. `backend/tests/unit/test_terms.py` fails if the two differ; change both together. |
| `mocks/browser.ts`                    | Starts the worker; if a service worker cannot register, patches `window.fetch` instead (ID-card `<img>` requests are not intercepted then). |
| `mocks/node.ts`                       | The same handlers for Vitest (`server.listen()`).                           |
| `mocks/utils.ts`                      | URL helper, error envelope, auth, permission and CSRF guards for handlers.  |

### How it is kept out of production

1. `main.tsx`, `RootLayout.tsx` and `LoginPage.tsx` check `import.meta.env.DEV` and load the mock,
   persona and developer sign-in code with dynamic `import()`. In a production build those branches
   are constant false and the bundler drops the code. `lib/env.ts` also forces mocks off outside the
   dev server, so a `VITE_USE_MOCKS=true` left in `.env` or `.env.local` has no effect on a build.
2. The `drop-mock-service-worker` plugin in `vite.config.ts` deletes `dist/mockServiceWorker.js`; the
   nginx Dockerfile removes it again.
3. `pnpm check:dist` fails if `dist/` has the worker file or marker strings (`mockServiceWorker`,
   `setupWorker`, `Mock persona`, `mock-csrf-token`, `mock-google-id-token`). CI also greps `dist/`
   for "Developer sign-in".

## 9. Environment variables

Read at build time by Vite and typed in `src/lib/env.ts`. Files: `.env.example` (documentation),
`.env.development`, `.env.mocks`, `.env.api`, and the git-ignored `.env.local` and
`.env.development.local`.

| Variable                     | Default (in code)    | Effect                                                                                          |
| ---------------------------- | -------------------- | ----------------------------------------------------------------------------------------------- |
| `VITE_API_BASE_URL`          | `/api/v1`            | Prefix of every API call. Trailing slashes are removed.                                         |
| `VITE_USE_MOCKS`             | unset (off)          | `true` enables mocks. Dev server only.                                                          |
| `VITE_MOCK_AREAS`            | all areas when unset | Areas the mock serves (section 8). Empty string: none.                                          |
| `VITE_GOOGLE_CLIENT_ID`      | empty                | Google OAuth client ID, the same value as the backend's `GOOGLE_CLIENT_ID`. Empty: /login says sign-in is not set up. |
| `VITE_PRIVACY_CONTACT_EMAIL` | empty                | Still parsed into `env.privacyContactEmail` (one plain ASCII address, the same rule as the backend's `PRIVACY_CONTACT_EMAIL`; anything else becomes empty), but no page reads it since 21 Dec 2026: /privacy shows the published or built-in notice, which names its own contacts. Whether to drop the variable (here, in the Dockerfile and in the deploy) is undecided. |
| `VITE_DEV_LOGIN`             | `false`              | `true` shows the developer sign-in on /login. Dev server only.                                  |

Not Vite variables: `API_PROXY_TARGET` (read by `vite.config.ts`, default `http://localhost:8000`,
where the dev server proxies `/api`) and `E2E_BASE_URL` (Playwright base URL, default
`http://localhost:8080`).

The production image (`deploy/nginx/Dockerfile`) takes four build arguments: `VITE_API_BASE_URL`
(default `/api/v1`), `VITE_USE_MOCKS` (default `false`), `VITE_GOOGLE_CLIENT_ID` and
`VITE_PRIVACY_CONTACT_EMAIL` (unused by the pages, see above). `VITE_DEV_LOGIN` is not passed. The values are baked into the bundle, so
changing one means rebuilding the image.

## 10. npm scripts

From `frontend/package.json`. Run with `pnpm <name>`.

| Script         | Runs                                  | What it does                                                                    |
| -------------- | ------------------------------------- | ------------------------------------------------------------------------------- |
| `dev`          | `vite`                                | Dev server on port 5173, `.env.development`.                                    |
| `dev:mocks`    | `vite --mode mocks`                   | Dev server, all areas mocked (`.env.mocks`).                                    |
| `dev:api`      | `vite --mode api`                     | Dev server, no mocks (`.env.api`).                                              |
| `build`        | `tsc -b && vite build`                | Type-check, then build to `dist/` (also writes `dist/sw.js` and `manifest.webmanifest`). |
| `preview`      | `vite preview`                        | Serves `dist/` on port 4173.                                                    |
| `check:dist`   | `node scripts/check-dist.mjs`         | Verifies `dist/` (section 13).                                                  |
| `check:budget` | `node scripts/check-budget.mjs`       | Enforces the size budget (section 13).                                          |
| `typecheck`    | `tsc -b`                              | TypeScript check only.                                                          |
| `lint`         | `eslint . --max-warnings=0`           | ESLint with typescript-eslint, react-hooks, react-refresh and jsx-a11y.         |
| `test`         | `vitest run`                          | Unit and page tests once.                                                       |
| `test:watch`   | `vitest`                              | The same, watching files.                                                       |
| `e2e`          | `playwright test`                     | Browser tests against the Docker stack.                                         |
| `e2e:mocks`    | `playwright test -c playwright.mocks.config.ts` | The specs written for the mock backend, against `pnpm dev:mocks` (no Docker): the `install-*`, `history-*` and `layout-*` specs (`install-popup`, `install-footer-focus`, `install-keep-clear`, `install-login-footer-room`, `install-card-retry`, `history-table-wrap`, `history-book-back`, `history-session-ends-on-book`, `layout-text-zoom`, `layout-toast-room`, `layout-staff-bar`) on an Android phone (Chromium, Pixel 7) and an iPhone 16 (WebKit), and `super-admin-native-fields` on the iPhone and desktop Chromium (1366 x 768). Starts the dev server unless one runs at `E2E_BASE_URL` (default port 5173). CI runs it, one job per project (section 11). |
| `e2e:up`       | `node e2e/stack.ts up`                | `docker compose up -d --build --wait` for the e2e stack, clock moved back to at most noon IST. |
| `e2e:down`     | `node e2e/stack.ts down`              | `docker compose down -v` for the e2e stack.                                     |
| `format`       | `prettier --write .`                  | Format all files.                                                               |
| `format:check` | `prettier --check .`                  | Check formatting.                                                               |
| `brand:build`  | `node scripts/build-brand-assets.mjs` | Regenerate the favicon, Apple touch icon and PWA icons with `sharp` from the official mark in `scripts/brand/ahmedabad-university-mark.png` (ADR-020). Run it only after replacing that file. |

TypeScript is strict (`tsconfig.app.json`) and also sets `noUnusedLocals`, `noUnusedParameters`,
`erasableSyntaxOnly` and `verbatimModuleSyntax`.

## 11. Tests

### Unit and page tests (Vitest)

- Config: `vitest.config.ts` (extends `vite.config.ts`). Environment jsdom, set-up file
  `src/test/setup.ts`, 20 s test timeout.
- Includes `src/**/*.test.ts(x)` (about 160 files, next to the code) and `e2e/**/*.test.ts` (pure
  helpers of the e2e suite; no stack needed).
- `setup.ts` fixes the clock at Friday 11 December 2026, 2:20 PM IST. Only `Date` is faked and it keeps
  ticking.
- Page tests render whole flows (router, guards, layouts, Query, mock backend through `mocks/node.ts`)
  using `src/test/app.tsx` (signs in as a mock persona) and `src/test/utils.tsx` (`makeMe`,
  `makeSession`, `renderRoutes`). jsdom never loads images, so ID-check tests use
  `src/test/autoLoadIdPhotos.ts`: it fires `load` for each ID photo that appears (decisions wait for it).
- Accessibility: `src/a11y.axe.test.tsx` scans every route (`src/test/routeInventory.ts` reads the list
  from `router.tsx`) for each role and stage at 375 and 1280 px. `src/a11y.interactions.test.tsx` and
  `components/ui/a11y.components.test.tsx` cover open sheets, keyboard flows and shared components.
  jsdom cannot measure contrast, so `styles/contrast.test.ts` checks the token pairs.
- Build-script tests: `src/test/checkBudget.test.ts`, `src/test/brandAssets.test.ts`.

### End-to-end tests (Playwright)

- Config: `playwright.config.ts`. A real browser against the Docker Compose stack (API, database,
  worker, mail catcher, nginx) at `E2E_BASE_URL` (default `http://localhost:8080`). Start it with
  `pnpm e2e:up`. It uses its own Compose project, so it cannot reset the development database.
- One worker only, because the specs share one database. Service workers are blocked except in the PWA
  spec. Time zone `Asia/Kolkata`. Retries: 1 in CI, 0 locally. `global-setup.ts` resets the data and
  refuses to start when the stack's clock is too close to midnight.
- Sign-in uses the API's `AUTH_TEST_MODE`; the browsers block Google hosts.

| Project            | Device                     | Specs                                                          |
| ------------------ | -------------------------- | -------------------------------------------------------------- |
| `desktop-chromium` | Desktop Chrome, 1366 x 768 | shared, student, staff and super-admin specs, PWA              |
| `mobile-webkit`    | iPhone 13                  | shared and student specs                                       |
| `mobile-chromium`  | Pixel 7                    | staff and super-admin specs, `a11y.spec.ts`                    |

Specs in `e2e/`: `a11y` (axe on every route, role and state), `sign-in-google-script`, `sign-in-page`,
`student-books-court`, `student-reads-terms`, `staff-books-own-court`, `staff-cancels-booking`,
`staff-checks-ids`, `super-admin-blocks-court`, `super-admin-publishes-privacy`,
`super-admin-repeating-block`, `super-admin-retries-email`, `super-admin-sets-up-sports`,
`pwa-service-worker`, `university-name` (since 25 Dec 2026 also the names of downloaded files),
`super-admin-native-fields` (25 Dec 2026: the native time and date fields at 200% text and their
focus ring), `install-popup`, `install-footer-focus`, `install-keep-clear` and
`install-login-footer-room` (all four, and `super-admin-native-fields`, also run without the
stack: `pnpm e2e:mocks`), and `history-table-wrap`, `history-book-back`,
`history-session-ends-on-book`, `install-card-retry`, `layout-text-zoom`, `layout-toast-room` and
`layout-staff-bar` (only with `pnpm e2e:mocks`: no Docker project matches the `history-*` and
`layout-*` specs, and `install-card-retry` skips itself elsewhere, as it needs the app's mock worker;
25 Dec 2026: 200% text on phones, room under toasts, the card's code loaded afresh, the staff phone
bar, History's sticky column names and the "Right now" tiles at large text). Helpers are in `e2e/helpers/` (API, auth,
fixtures, mail catcher, outbox, axe). `e2e/fixtures/` holds two sample ID photos.

`pnpm e2e:mocks` (`playwright.mocks.config.ts`) runs
`install-popup`, `install-footer-focus` (WebKit only), `install-keep-clear` (LB-1: the card never
covers the marked sign-in slot), `install-login-footer-room` (WebKit: the footer scrolls clear of
the card), `install-card-retry` (WebKit: a tap loads the card's code afresh after a failed load),
`history-table-wrap`, `history-book-back` (Book a court and Back: the Book tab on
"You're in!", a reload with the Invite sheet open), `history-session-ends-on-book` (F-01 and
F-07: the session ends with the confirm sheet open), `layout-text-zoom` (F-06: the whole page at
200% text, once loaded, with no exceptions), `layout-toast-room` (the room under toasts; on the
desktop sign-in page the Google button stays put as a toast comes and goes, also with classic
scrollbars, in a desktop Chrome it launches without `--hide-scrollbars`, and with the column scrolled;
1024 x 600 fits) and `layout-staff-bar` (the staff phone bar at 200% text, History's sticky column
names at 900 and 1280 px, the "Right now" tiles in one, two and four columns, keyboard focus never
under the bar or the column names, the New block wizard's bar) against `pnpm dev:mocks` on
`android-chromium` (Pixel 7) and `iphone-webkit` (iPhone 16), plus `super-admin-native-fields` on
`iphone-webkit` (200% text) and `desktop-chromium` (1366 x 768: the focus ring on every part of
Block courts', Booking rules' and, since 25 Dec 2026, Activity log's date and time fields). One
worker; one retry in CI, none locally. The popup's signed-in cases (student home, staff page), the
History specs and the layout specs run only there. Every spec written for the mock backend (it
reads `E2E_MOCKS` or names `pnpm e2e:mocks`) must be matched by a project:
`e2e/mocksConfig.test.ts` (Vitest) checks that, and that the CI job is in place. Since
25 Dec 2026 CI runs it in `frontend.yml`, one job per project ("Playwright, mock backend
(<project>)", stopped after 30 minutes); the Playwright report is uploaded when a job fails.

### Live site checks (`e2e-live/`)

`playwright.live.config.ts` checks the deployed site (`LIVE_URL`, default the production host),
signed out and read-only: `GET`s, one CORS preflight and three unauthenticated `POST`s that must be
refused; nothing signs in or submits a form. Since 25 Dec 2026 every device project runs only
`pages` (each public page once, in one visit, with the layout, axe and install-card checks), and the
rest runs on one project per engine (`MORE_SPECS` and `specsFor()` in the config): `desktop-chrome`
(`a11y`, `routes`, `pwa`, `install`), `desktop-firefox` (`a11y`, `routes`, `pwa`), `desktop-safari`
(`pwa`) and `iphone-15-pro` (`routes`, `install`). `api-headers` runs on project `http`, and
`self-check` checks the suite's own helpers against local pages, offline. Device projects (14, or 13
without Edge) cover desktop Chrome (also at 1920 x 1080), Firefox, Safari (WebKit) and Edge (when
installed), iPhone SE, iPhone 15 Pro (also landscape), iPad Pro 11, Pixel 7 (also landscape, 863 x
360), 320 px and 360 px Android phones and a Galaxy Tab S9. Service workers are blocked everywhere
except `pwa.spec.ts` (and `install.spec.ts`'s own Chrome profile), and a full run sends about 940
requests to the site (the count is in the config's header). Helpers in `e2e-live/support/`:
`live.ts` (`PUBLIC_PAGES`, `PROTECTED_ROUTES`, the artefact writer, the service-worker refusal),
`installCard.ts` (the card-over-button check, closing the card before a footer tap) and `focus.ts`
(the focus check); output in `e2e-live/results/` (git-ignored). Run with `pnpm exec playwright test -c
playwright.live.config.ts`; the rules and every project are in
[testing-strategy.md](../../docs/04-engineering/testing-strategy.md#live-cross-browser-suite-frontende2e-live-22-dec-2026).

### What runs where

| Check                                                                          | Local command                              | CI workflow                                                                                    |
| ------------------------------------------------------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Lint, typecheck, Vitest, build, `check:dist`, `check:budget`, no developer sign-in in `dist/` | section 10                                 | `.github/workflows/frontend.yml` (changes under `frontend/`, on pull requests and pushes to `main`) |
| Playwright                                                                     | `pnpm e2e:up`, `pnpm e2e`, `pnpm e2e:down` | `.github/workflows/e2e.yml` (every pull request and push to `main`)                            |
| The mock-backend specs without Docker                                          | `pnpm e2e:mocks`                           | `.github/workflows/frontend.yml`, `Playwright, mock backend (<project>)` (same triggers)        |
| Live site, read-only, cross-browser                                            | `pnpm exec playwright test -c playwright.live.config.ts` | none (run by hand)                                                               |

`format:check` is not run by `frontend.yml` or `e2e.yml`.

## 12. PWA and service worker

The app is installable and, offline, opens to its own error screens. Design record:
[`docs/05-decisions/ADR-015-installable-app-service-worker.md`](../../docs/05-decisions/ADR-015-installable-app-service-worker.md).

| Piece                              | What it does                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------- |
| `src/pwa/sw.js`                    | The worker source, with two placeholders.                                             |
| `src/pwa/buildServiceWorker.ts`    | Fills the placeholders: the files to keep on install and a build id made from every built file's name. |
| `vite.config.ts`                   | Plugin `app-service-worker` writes `dist/sw.js` after the build. Plugin `web-manifest` serves and emits `/manifest.webmanifest`, with content-hashed icon URLs, from `src/assets/brand/manifest.json`. |
| `src/pwa/registerServiceWorker.ts` | Registers `/sw.js` (production only, from `main.tsx`), notices a waiting version, swaps only when the user asks, then reloads once. Reads `controller` before `register()`: on a page that loaded without a worker, the first worker is the install, never an update (WebKit reports it `installed` after it already controls the page; ADR-015 addendum 23 Dec 2026). |
| `src/pwa/UpdateNotifier.tsx`       | Toast "A new version of the app is ready" with a Reload button. Never reloads by itself. Reload moves focus off the toast (the action's `returnFocus`) and shows "Reloading…"; a page still there after `RELOAD_WAIT_MS` (10 s) gets "The app didn't reload. Try again, or close the app and open it again." with Try again (24 Dec 2026). The install popup waits while it (or any toast) is on screen. |
| `src/features/install/`            | The "Install the app" popup and the kept `beforeinstallprompt` event (6.12).          |
| `src/pwa/reloadOnStaleChunk.ts`    | If a lazy file is gone after a release (`vite:preloadError`), reload once; never in a loop (one reload per minute). Not while offline: the error page says "You're offline" instead. |

The installed app is named "Ahmedabad University Sports Booking", with the short name "Sports
Booking" under the home-screen icon (`manifest.json` `name` and `short_name`; in `index.html`,
`application-name`, `apple-mobile-web-app-title` and `<title>`). Never "AU".

Worker behaviour (`sw.js`): on install it keeps `/index.html`, the manifest and the files `index.html`
loads. Other `/assets/*` files are kept the first time they are used. It ignores `/api/*`, non-GET
requests, other origins and `/sw.js`. Page navigations try the network first and fall back to the kept
`/index.html`. Old caches (prefix `au-sports-`) are deleted on activate. A new worker waits until the
page sends `SKIP_WAITING`.

In `pnpm dev` there is no app worker (the mock worker owns the scope). To try it: `pnpm build`,
`pnpm preview`, open `http://localhost:4173` in Chrome, rebuild, and bring the tab to the front.

## 13. Build checks and performance budget

### `scripts/check-dist.mjs` (`pnpm check:dist`)

Run after `pnpm build`. It fails when:

- `dist/mockServiceWorker.js` exists, or any built file contains a mock marker (section 8);
- `dist/sw.js` is missing, still has a placeholder, does not keep `/index.html`, the manifest and every
  file `index.html` loads, lists a file that is not built, or lists anything under `/api`;
- a picture in `dist/assets` breaks the image-format rule in the script. (The old "no AU logo file"
  check of #107 is gone: the University's official logo ships since 20 Dec 2026.)
- `index.html` or the bundle would break the Content-Security-Policy nginx sends: an inline script or
  style, a `style=` attribute, an inline event handler, a source that is not the same origin, not exactly
  one `<meta name="csp-nonce" content="__CSP_NONCE__" />`, a font inlined as a data URL, CSS loading
  from another origin, or the `heic2any` worker code.

### `scripts/check-budget.mjs` (`pnpm check:budget`)

Measures bytes, never time, so the result does not depend on the machine. JavaScript and CSS are
measured gzipped (level 9). 1 KB is 1000 bytes.

| Limit                                        | Value                                                                  |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| First visit to `/login`, JavaScript, gzipped | 200 KB                                                                 |
| First visit to `/book`                       | 200 KB                                                                 |
| First visit to `/admin`                      | 250 KB                                                                 |
| CSS, gzipped                                 | 35 KB                                                                  |
| `.woff2` files in `dist/`                    | at most 5, Latin subsets only                                          |
| Preloaded fonts                              | Source Sans 3 weights 400 and 600, and the files must exist in `dist/assets` |

"First visit" means the entry chunk and preloads in `index.html`, the route's page chunk and the chunks
it imports statically. The check also fails if `heic2any`, `browser-image-compression`, `recharts` or
`msw` (and `@react-oauth/google` for `/book` and `/admin`) appear in those first-visit graphs. To change
a limit, edit `BUDGET` in the script and the matching test in `src/test/checkBudget.test.ts`.

## 14. Known issues

Found while writing this reference. Not fixed here.

1. **`pnpm dev` does not mock.** `.env.development` sets `VITE_USE_MOCKS=true` with an empty
   `VITE_MOCK_AREAS`, which means no areas. Use `pnpm dev:mocks` for the offline demo. The old
   frontend README said `pnpm dev` mocks everything.

Fixed on this branch: the terms and privacy endpoints were not mocked in the browser because
`src/mocks/areas.ts` had no pattern for them. `/terms`, `/me/terms` and `/privacy` now belong to the
`onboarding` area and `/admin/terms` and `/admin/privacy` to `staffSetup` (section 8).
