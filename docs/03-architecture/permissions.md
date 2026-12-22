# Role-Based Access Control (RBAC)

> Every user has exactly one `users.role`: `student`, `super_admin` or `admin`. Since the sports office's decisions of 14 Dec 2026 ([ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md), migration 0025) there are two staff roles and their permissions are fixed. Reception admin was renamed Admin, View only was retired, and the `id_approver_roles` setting was dropped. The API enforces every permission on every request; the UI only hides what a role can't use.

## 1. Roles
- **Student (`student`, `PENDING` / `REVOKED` / `EXPIRED`):** View the live slot grid (never who booked), profile, their status page (`/pending`, `/rejected` or `/reverify`), and onboarding (`/onboarding/photos`: storage consent and the ID card photos) only. They accept the rules first (`/terms`, `POST /me/terms`, which since 22 Dec 2026 also agrees to the current privacy notice), every time they send photos: the first time, after a rejection and at a renewal, and again whenever new rules or a new privacy notice are published.
- **Student (`student`, `APPROVED`):** Accept the new rules whenever a Super admin publishes a new version, and (since 22 Dec 2026) the privacy notice whenever a new one is published (`/terms`, `POST /me/terms`, one tick for both; an approval keeps the acceptance they gave before sending their photos). View the grid, book **one whole court per slot** within `advance_booking_days`, `system_settings` quotas/cutoffs, and up to their `verified_until` date; share an invite card with friends; self-cancel when `enable_self_cancellation` is enabled (`now_ist < start_time` and `start_time - now_ist >= self_cancel_cutoff_mins`, or within the 3-minute `created_at` grace window while `now_ist < end_time`); and view personal booking history. Students never see who booked another court.
- **Super admin (`super_admin`):** The sports office manager. Everything in the staff matrix below, and (with an `@ahduni.edu.in` account) booking courts for themselves.
- **Admin (`admin`):** Front desk and sports staff. Booking courts for themselves, and everything except changing the **Booking rules** (including the terms and conditions) and adding sports or setting how many courts they have (Sports & courts). On Staff & roles an Admin may only add, change or remove Admins.
- *Retired on 14 Dec 2026:* **View only** (`view_only`). Existing View only accounts became `PENDING` students, as if removed on Staff & roles (a system `STAFF_REMOVED` audit row, no email). Reception admins became Admins.

Staff roles do **not** upload ID cards or need verification and **never expire**. Staff accounts are stored with `verification_status = 'APPROVED'` and no `verified_until`.

**Staff can also book (decided 19 Dec 2026, [ADR-017](../05-decisions/ADR-017-staff-book-and-personal-super-admin.md)).** "Super admin can access admin as well as user, and the admin can access user of their own, but user only locked to his own." A Super admin or Admin with an `@ahduni.edu.in` account may use the student booking side for themselves: book a court (`POST /bookings`), see their own bookings and quota (`GET /me/bookings`, `GET /me/quota/today`) and cancel their own bookings (`POST /bookings/{id}/cancel`). The student rules apply unchanged: the advance window, the walk-in cutoff, the quota per person, one booking per slot and the self-cancel window. Before booking they accept the current rules and privacy notice (`POST /me/terms`; `403 TERMS_NOT_ACCEPTED` until then), the first time and after every new version of either (the privacy notice since 22 Dec 2026); they are never asked at sign-in. There is no ID check and no `verified_until` cap. A Super admin signed in with a personal `@gmail.com` account ([auth.md](./auth.md)) cannot book or accept the rules: `403 FORBIDDEN_ROLE` "Please sign in with your @ahduni.edu.in account to book courts." Students keep seeing only their own bookings and data; they never see who booked a court, staff included. The staff matrix below is unchanged: an Admin still cannot open the Super admin pages.

## 2. Staff Permission Matrix

| Capability | Super admin | Admin |
|---|---|---|
| See Home and today's numbers (dashboard, stats) | Can do | Can do |
| Approve / reject student IDs (incl. approving several at once, extending expiry, deleting photos on request) | Can do | Can do |
| Manage bookings (cancel a booking with a reason, optional manual booking) | Can do | Can do |
| Block courts (create / edit / remove blocks, recurring) | Can do | Can do |
| Staff & roles | Can do (anyone) | Admins only |
| History & export (download spreadsheet) | Can do | Can do |
| Activity log (audit log) | Can do | Can do |
| Booking rules (all `system_settings`, including the terms and conditions text), Sports & courts (add sports, set how many courts each has) | Can do | No |
| Book courts for themselves, see and cancel their own bookings (19 Dec 2026; a role check, not a permission) | Can do (`@ahduni.edu.in` account only) | Can do |

How existing actions map onto the matrix:
- **ID row** also covers revoking a student, viewing ID card photos and deleting a student's stored photos on request (`DELETE_ID_PHOTOS`). Rejecting and stopping access always ask for a written reason and whether the student may send new photos (decision H16).
- **Staff & roles row:** an Admin may add only Admins (whatever role is asked for, they can only grant `admin`), may not change anyone's role to or from Super admin, and may not remove a Super admin. The API answers `403 FORBIDDEN_ROLE` "Only a Super admin can add, change or remove Super admins." This check runs after the `404` lookup and before the `409 LAST_SUPER_ADMIN` check (`app/services/staff.py`). It is the only place where code compares roles instead of permissions.
- **Manage bookings row** also covers the staff manual booking on behalf of a student (`POST /admin/bookings/manual`, #284).
- **Booking rules row** covers `system_settings` and the Rules & regulations text students accept (`/admin/terms`, R3), and retrying a failed email. It is the one thing only a Super admin can do. It also covers adding sports and setting how many courts each has (`/admin/sports`, decision of 18 Dec 2026, [ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)): the product owner chose Super admin only, and widening it later is one line in the role table. There are no programmes pages.

## 3. Who Approves IDs (removed)
*Until 14 Dec 2026 a `system_settings.id_approver_roles` list decided which staff roles held `REVIEW_IDS` (default `super_admin` + `reception_admin`, with a validator in `app/services/settings_rules.py` and the check `ck_system_settings_id_approver_roles_valid`). Migration 0025 dropped the column, the check and the validator. Both staff roles now always approve IDs.*

## 4. Server-Side Enforcement (FastAPI)
- **Read from the database on every request.** The existing `get_current_user` dependency loads the user (role and `verification_status`) from PostgreSQL on every request — never from the JWT ([auth.md](./auth.md)) — so role changes and removals take effect immediately. No setting changes a role's permissions.
- **Permission constants.** Endpoints declare *what* they need, not *which roles*; one map turns roles into permissions. This replaces the old single `require_admin` check.

| Permission | Roles | Covers (see [api-design.md](./api-design.md) for the full endpoint list) |
|---|---|---|
| `VIEW_DASHBOARD` | all staff | Home and today's numbers (`GET /admin/home`), analytics (`GET /admin/analytics`) |
| `VIEW_BOOKINGS` | all staff | Today board and per-slot rosters (`GET /admin/bookings/today`, `GET /admin/bookings/roster`) |
| `MANAGE_BOOKINGS` | all staff | Cancel a booking with a reason (`POST /admin/bookings/{id}/override` with `CANCEL`), manual booking on behalf of a student (`POST /admin/bookings/manual`) |
| `REVIEW_IDS` | all staff | Approve, approve several at once, reject/revoke (one student at a time) (choosing whether the student may send new photos), set, extend or shorten `verified_until`, view ID photos (`GET /admin/users`, `GET /admin/users/{id}`, `POST /admin/users/bulk-approve`, `PATCH /admin/users/{id}/status`, `PATCH /admin/users/{id}/verification`, `GET /admin/users/{id}/id-card/{side}`) |
| `DELETE_ID_PHOTOS` | all staff | Delete a student's stored ID photos on request (`DELETE /admin/users/{id}/id-card`) |
| `BLOCK_COURTS` | all staff | `/admin/blocks*` (list, preview, create, edit, delete, single or series) |
| `MANAGE_SETUP` | `super_admin` | `/admin/settings` (Booking rules), `/admin/terms` (rules & regulations, R3), `/admin/privacy` (the privacy notice, 21 Dec 2026; `GET /privacy` itself is public), `/admin/sports` (Sports & courts: add a sport, set its courts, close, reopen, rename; 18 Dec 2026), `/admin/privacy` (the Privacy notice editor, `GET` and `POST`; 21 Dec 2026, [ADR-019](../05-decisions/ADR-019-privacy-notice-in-app.md)), `POST /admin/email-outbox/{id}/retry` |
| `MANAGE_STAFF` | all staff | `/admin/staff*` (list, add by email, change role, remove); an Admin only for Admins (§2) |
| `VIEW_HISTORY` | all staff | `GET /admin/bookings/history` (JSON, CSV, `.xlsx`) |
| `VIEW_AUDIT_LOG` | all staff | `GET /admin/audit-logs`, `GET /admin/email-outbox/summary`, `GET /admin/email-outbox` (email problems, #81) |

Wire values: each constant's lowercase value (`view_dashboard`, `view_bookings`, `manage_bookings`, `review_ids`, `delete_id_photos`, `block_courts`, `manage_setup`, `manage_staff`, `view_history`, `view_audit_log`) is what `GET /me` sends in `permissions`. Effective matrix:

| Permission | `student` | `super_admin` | `admin` |
|---|---|---|---|
| `view_dashboard` | – | ✓ | ✓ |
| `view_bookings` | – | ✓ | ✓ |
| `manage_bookings` | – | ✓ | ✓ |
| `review_ids` | – | ✓ | ✓ |
| `delete_id_photos` | – | ✓ | ✓ |
| `block_courts` | – | ✓ | ✓ |
| `manage_setup` | – | ✓ | – |
| `manage_staff` | – | ✓ | ✓ (Admins only) |
| `view_history` | – | ✓ | ✓ |
| `view_audit_log` | – | ✓ | ✓ |

The same matrix as data — each role's permissions, the Admin's staff scope (`staff_scope`) and the frontend names — is [role-permissions.json](./role-permissions.json). A backend test (`tests/unit/test_role_permissions_json.py`) checks it against `ROLE_PERMISSIONS`, `permissions_for()` and the `Permission` constant in `frontend/src/auth/permissions.ts`.

```python
# app/auth/permissions.py (abridged)
# Role and STAFF_ROLES come from app.models.enums (shared with the User model and the schemas;
# ck_users_role lists the same values) and are re-exported here, never redefined.
from app.models.enums import STAFF_ROLES, Role

class Permission(StrEnum):
    VIEW_DASHBOARD = "view_dashboard"
    ...                                   # the ten constants above
    VIEW_AUDIT_LOG = "view_audit_log"

ALL_STAFF = frozenset(Permission) - {Permission.MANAGE_SETUP}   # all but the Booking rules page
ROLE_PERMISSIONS: Mapping[Role, frozenset[Permission]] = MappingProxyType({  # read-only
    Role.STUDENT: frozenset(),
    Role.ADMIN: ALL_STAFF,
    Role.SUPER_ADMIN: frozenset(Permission),
})

def permissions_for(user: User) -> frozenset[Permission]:
    return ROLE_PERMISSIONS.get(user.role, frozenset())   # no setting changes them

class PermissionDependency:  # what require_permission(...) returns
    def __init__(self, permissions: frozenset[Permission]) -> None:
        self.__required_permissions__ = permissions  # marker read by the startup check and tests

    async def __call__(self, user: User = Depends(get_current_user)) -> User:
        if not user.is_staff:  # students are outside the staff matrix
            raise ApiError(403, ErrorCode.FORBIDDEN, "You don't have access to this.")
        if not self.__required_permissions__ <= permissions_for(user):
            raise ApiError(403, ErrorCode.FORBIDDEN_ROLE, "You don't have permission to do this.")
        return user

def require_permission(*needed: Permission) -> PermissionDependency: ...  # staff holding ALL of them
def require_roles(*roles: Role) -> RoleDependency: ...  # role-only checks such as "students only";
# marker __required_roles__; a refused staff member gets FORBIDDEN_ROLE, anyone else FORBIDDEN

# Usage
@router.post("/admin/blocks", status_code=201)
async def create_block(
    body: BlockCreate,
    user: Annotated[User, Depends(require_permission(Permission.BLOCK_COURTS))],
): ...
```

- **Order of checks.** Not signed in → `401 UNAUTHENTICATED` (from `get_current_user`). FastAPI runs dependencies before it validates path, query and body parameters, so a refused caller with a well-formed request gets the `403`, not a `422`. Two exceptions: a body that is not valid JSON is rejected with `422` before any dependency runs, and dependencies declared before the permission dependency run (and can fail) first. So declare `require_permission(...)` in the route's or router's `dependencies=[...]` (those run first) or as the handler's first dependency.
- **Deny by default.** Every route that can answer a URL under `/api/v1/admin` must have a `require_permission(...)` dependency — as a parameter, in the route's or its router's `dependencies=[...]`, or anywhere in its dependency tree. `create_app()` (and the app's startup, for routes added later) raises `RuntimeError` naming every route without one, so such an app never starts. The check follows included routers, looks inside mounts, sub-apps and hosts that could reach the prefix (a mount whose routes cannot be listed, such as static files, always fails it), and also catches paths whose parameters or catch-alls can match it (`/api/v1/{section}/home`, `/api/v1/admin{rest:path}`). Plain Starlette routes and websocket routes there always fail it, and `require_roles(...)` alone does not count for `/admin` routes.
- **Student-only endpoint.** `POST /me/onboarding` (the ID card photos) uses `require_roles(Role.STUDENT)`: staff never upload ID cards (`403 FORBIDDEN_ROLE`).
- **Booking endpoints (students and staff, 19 Dec 2026).** `POST /bookings`, `POST /bookings/{id}/cancel` and `POST /me/terms` use `require_roles(Role.STUDENT, Role.ADMIN, Role.SUPER_ADMIN)` (one shared object, so the per-user rate limits count staff exactly like students). The service then decides: a student must be verified (`403 ACCOUNT_UNVERIFIED`, and the booking date no later than `verified_until`); a staff member must have an `@ahduni.edu.in` account (`403 FORBIDDEN_ROLE` for a personal-account Super admin); both must have accepted the current terms and (since 22 Dec 2026) the current privacy notice (`403 TERMS_NOT_ACCEPTED`). `GET /me/bookings` and `GET /me/quota/today` answer any signed-in user with the caller's own data only.
- **Students are locked to their own data.** Nothing a student can call returns another user's bookings, profile, ID photos or history: `POST /bookings/{id}/cancel` looks the booking up by id **and** the caller's `user_id` (another person's booking is `404 NOT_FOUND`, never `403`, so ids can't be probed); `GET /me`, `GET /me/bookings` and `GET /me/quota/today` take no user id; `GET /slots` gives counts and the caller's own booking only; ID photos (`/admin/users/{id}/id-card/{side}`), history (`/admin/bookings/history`) and every other `/admin/*` route answer a student `403 FORBIDDEN`. Attack tests keep this true (`tests/authz`, `tests/integration/test_staff_self_booking.py`).
- **Denied requests** return `403 FORBIDDEN_ROLE` when a staff role lacks the permission, and `403 FORBIDDEN` when a student calls any `/admin/*` endpoint, whatever the UI shows ([error-handling.md](../04-engineering/error-handling.md)).
- **The UI asks, it doesn't guess.** `GET /me` returns the user's `role` and, for staff, their `permissions`; the React app uses that list to decide what to show.
- **Frontend names.** `frontend/src/auth/permissions.ts` uses the same wire values, under the same upper-case names, for all ten permissions (including `DELETE_ID_PHOTOS` and `MANAGE_STAFF`). There is no separate export permission: viewing and downloading history both use `VIEW_HISTORY`. `can()` already prefers the `permissions` list from `GET /me` and falls back to the role table; what is left for #84 is a frontend test of that table against [role-permissions.json](./role-permissions.json).

  | Backend (`app/auth/permissions.py`) | Wire value | Frontend (`Permission.*` in `permissions.ts`) |
  |---|---|---|
  | `Permission.VIEW_DASHBOARD` | `view_dashboard` | `Permission.VIEW_DASHBOARD` |
  | `Permission.VIEW_BOOKINGS` | `view_bookings` | `Permission.VIEW_BOOKINGS` |
  | `Permission.MANAGE_BOOKINGS` | `manage_bookings` | `Permission.MANAGE_BOOKINGS` |
  | `Permission.REVIEW_IDS` | `review_ids` | `Permission.REVIEW_IDS` |
  | `Permission.DELETE_ID_PHOTOS` | `delete_id_photos` | `Permission.DELETE_ID_PHOTOS` |
  | `Permission.BLOCK_COURTS` | `block_courts` | `Permission.BLOCK_COURTS` |
  | `Permission.MANAGE_SETUP` | `manage_setup` | `Permission.MANAGE_SETUP` |
  | `Permission.MANAGE_STAFF` | `manage_staff` | `Permission.MANAGE_STAFF` |
  | `Permission.VIEW_HISTORY` | `view_history` | `Permission.VIEW_HISTORY` (viewing and export) |
  | `Permission.VIEW_AUDIT_LOG` | `view_audit_log` | `Permission.VIEW_AUDIT_LOG` |
- **Tests:** a permission-matrix test calls every `/admin/*` endpoint as each role and checks it gets success, `403 FORBIDDEN_ROLE` (staff) or `403 FORBIDDEN` (students) exactly as the matrix says. The table is `backend/tests/authz/role_matrix.py`, written by hand from this page and [api-design.md](./api-design.md); `backend/tests/authz/test_role_matrix.py` runs each row whose route is registered and lists the rest as skipped, and fails if a registered `/api/v1/admin` route has no row ([testing-strategy.md](../04-engineering/testing-strategy.md)).

## 5. Staff Accounts
- **Bootstrap:** On **initial user creation**, an email listed in the `SUPER_ADMIN_EMAILS` environment variable (renamed from `ADMIN_EMAILS`) is created as `super_admin`, skipping onboarding. After that, the database role wins: later sign-ins never re-apply the environment variable, so role changes made on Staff & roles stick.
- **Personal Super admins (19 Dec 2026):** a personal address in `SUPER_ADMIN_EMAILS` (on a domain in `SUPER_ADMIN_PERSONAL_DOMAINS`, default `gmail.com`) signs in as a Super admin only ([auth.md](./auth.md)). It can never be added on Staff & roles, by the CLI or through the database, never made an Admin (`403 DOMAIN_RESTRICTED` "Only @ahduni.edu.in accounts can be Admins."), never books, and is locked out at its next request once it leaves the list or is removed on Staff & roles.
- **Pre-created by email:** When staff add a staff member on **Staff & roles** (`/admin/staff`, `POST /admin/staff`), a `users` row is created straight away with the lowercase `@ahduni.edu.in` email (any other address, a Super admin included, is `403 DOMAIN_RESTRICTED` "Only @ahduni.edu.in accounts can be added as staff."), the chosen role (`admin` if none is given; an Admin can only grant `admin`) and `verification_status = 'APPROVED'` ([database.md](./database.md)). On that person's first Google sign-in they get the role — no onboarding, no ID upload, no expiry — and `full_name` is filled in from Google. If the email already belongs to a student account, that account switches to the staff role from its next request: the same `UPDATE` sets `verification_status = 'APPROVED'` and clears `verified_until` and `expiry_reminder_sent_at`, because `ck_users_staff_always_approved` requires staff rows to be approved with no expiry ([database.md](./database.md)).
- **Change role / remove:** Super admins can change any staff member's role or remove them; Admins can only remove Admins (§2). Removing a staff member takes the staff role away: the account goes back to `role = 'student'` with `verification_status = 'PENDING'` and `verified_until` cleared in one `UPDATE`, so the approved-student `CHECK` is never violated ([database.md](./database.md)); it would need ID verification before it could book, or an unused, unreferenced pre-created row is deleted. Bookings that have not ended are cancelled in the same transaction, including the ones the person made for themselves as staff, with one cancellation email. Addresses listed in `SUPER_ADMIN_EMAILS` always retain the pending student row to prevent bootstrap from restoring access. Staff access ends on the person's next request.
- **Last Super admin protection:** The API refuses (`409 LAST_SUPER_ADMIN`) any role change or removal that would leave no Super admin who has signed in at least once — including a Super admin demoting or removing themselves when they are the last one. The check runs inside the same transaction as the change and locks the Super admin rows (`SELECT ... FROM users WHERE role = 'super_admin' ORDER BY id FOR NO KEY UPDATE` — `users` rows are never locked `FOR UPDATE`; see [booking-engine.md §3](./booking-engine.md)), so two Super admins demoting each other at the same moment cannot leave the system with none.
- **Audit:** Every staff mutation — adding, re-roling, and removing staff, a staff member's own booking and self-cancellation (`BOOKING_STAFF_SELF_CREATED`, `BOOKING_STAFF_SELF_CANCELLED`, 19 Dec 2026), and every other change a staff member makes — writes an `audit_logs` row with the actor (`actor_id`), the action, the target, the time, and the before/after values in `details`.

## 6. UI Rule: Hide, Don't Disable
- Navigation items and actions a role can **never** use are **hidden**, not shown greyed out. (Hiding is only about tidiness and clarity — the API checks above are what actually protect each action.)
- Staff navigation visible per role (page routes from [pages.md](../02-design/pages.md)):

| Item | Route | Super admin | Admin |
|---|---|---|---|
| Home | `/admin` | Yes | Yes |
| Today | `/admin/today` | Yes | Yes |
| ID checks | `/admin/verifications` | Yes | Yes |
| Block courts | `/admin/blocks` | Yes | Yes |
| More → History & export | `/admin/history` | Yes | Yes |
| More → Staff & roles | `/admin/staff` | Yes | Yes (Admins only) |
| More → Sports & courts | `/admin/sports` | Yes | — |
| More → Booking rules | `/admin/settings` | Yes | — |
| More → Rules & regulations | `/admin/rules` | Yes | — |
| More → Activity log | `/admin/audit` | Yes | Yes |
| Your bookings → Book a court (19 Dec 2026) | `/book` | Yes (`@ahduni.edu.in` account only) | Yes |
| Your bookings → My bookings (19 Dec 2026) | `/my-bookings` | Yes (`@ahduni.edu.in` account only) | Yes |
| More → Sign out | — | Yes | Yes |

- Opening a hidden page by URL shows "You don't have access to this page" with a link to Home, and the API refuses the request (for example an Admin opening `/admin/settings`, `/admin/sports` or `/admin/rules`). Students who open any `/admin/*` URL are sent to `/book`, and the student layout never shows them a staff link.
- **Your bookings** items show only when `GET /me` `can_book` is true (a desktop sidebar group; on mobile a card on the More page; the bottom tabs are unchanged). On the student pages staff see **Sports office** (back to `/admin`) instead of Profile. A personal-account Super admin sees none of them.
- **Removed on 14 Dec 2026:** the full Courts & spots page (`/admin/venues`), Programmes (`/admin/programs`) and Help & how-to (`/admin/help`), and the View only banner. **Added on 18 Dec 2026:** More → Sports & courts (`/admin/sports`, Super admin only, hidden from an Admin).
- **Mobile bottom tabs (both roles):** Home, Today, IDs, Block, More.
- **Home** shows the same task-first layout to every staff role, minus the cards and buttons the role can't use.
