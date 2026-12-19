# ADR-009: Three Fixed Staff Roles (Super admin, Reception admin, View only)
> **Superseded by [ADR-014](./ADR-014-sports-office-feedback-dec-2026.md) (14 Dec 2026):** two staff roles, Super admin and Admin (renamed from Reception admin); View only and `id_approver_roles` are removed; an Admin can do everything except what needs `MANAGE_SETUP` (the Booking rules, Rules & regulations, Sports & courts and retrying failed emails). The rest of this ADR is history. *Since 19 Dec 2026 ([ADR-017](./ADR-017-staff-book-and-personal-super-admin.md)) staff may also book courts for themselves, so "Staff roles do not book courts" below no longer holds.*

- **Status:** Superseded by ADR-014 (2026-12-14). Accepted (2026-12-11). **Amended 2026-12-12 (#72, #48):** Reception admins may also block courts, and `id_approver_roles` (default Reception admin + Super admin) covers new IDs and renewals. Replaces the single `admin` role and the `student` ↔ `admin` promote/demote action.
- **Context:** The V1 docs had one `admin` role that could do everything — approve IDs, cancel bookings, block courts, change every booking rule, and promote other users — bootstrapped from `ADMIN_EMAILS`. The sports office is really several kinds of people: the manager who sets the rules, front desk staff who check IDs and handle the day's bookings, and coaches, wardens, and finance staff who only need to look. Giving all of them full admin power means anyone could change rules, block courts, or hand out admin access by mistake. The intern's wireframes proposed a three-role permission matrix, which the team adopted as is.
- **Decision:**
  - `users.role` is one of `student`, `super_admin`, `reception_admin`, `view_only`. Staff roles do not book courts, do not need ID verification, and never expire.
  - Permissions follow the intern's matrix exactly:

    | Capability | Super admin | Reception admin | View only |
    |---|---|---|---|
    | See Home and today's numbers (dashboard, stats) | Can do | Can see | Can see |
    | Approve / reject student IDs (incl. bulk approve, correcting programme/year, extending expiry) | Can do | Can do | No |
    | Manage bookings (mark no-show, undo no-show, cancel a player's booking with reason) | Can do | Can do | Can see only |
    | Block courts (create / edit / remove blocks, recurring) | Can do | Can do | No |
    | Change booking rules, courts & spots, programmes, staff & roles | Can do | No | No |
    | History & export (download spreadsheet) | Can do | Can do | Can do (view + download) |
    | Activity log (audit log) | Can do | No | No |

  - One setting stays configurable: `id_approver_roles` (the intern's "Who approves first-time users"), default Reception admin + Super admin; it covers approving new IDs and renewing old ones.
  - **Staff & roles** (Super admin only): add a staff member by AU email and role using three role cards ("Best for …", "Can …", "Can't …"), with View only pre-selected (least privilege) and a button that repeats the choice ("Add as View only"); granting Super admin asks once more. Super admins can change roles and remove staff, but the last Super admin can never be removed or demoted, including by themselves. Staff added by email get their role on first Google sign-in, with no ID upload. `SUPER_ADMIN_EMAILS` (renamed from `ADMIN_EMAILS`) bootstraps the first Super admins. Every staff change is audit-logged with before/after values.
  - **Enforcement:** the API checks permission constants on every request, with the role read from the database (`require_permission(...)` / `require_roles(...)` FastAPI dependencies — see [Permissions](../03-architecture/permissions.md)). `GET /me` returns the user's effective permissions for the UI.
  - **Hide, don't disable:** navigation items and actions a role can *never* use are hidden, not greyed out. A greyed-out button the user can never press only adds noise and raises "why can't I click this?" questions (Carbon design system and Smashing Magazine guidance on hidden vs disabled controls). View only users get a permanent gold "View only" tag in the header and one plain sentence — "You can view bookings and reports but can't make changes. Ask a Super admin if something needs fixing." — like Google Docs' "View only" mode, and no action buttons. This rule is about permanent, role-based limits; it does not change how temporary states (such as a full slot) are shown.
- **Consequences:**
  - Least privilege by default: front desk staff can't change rules, courts, programmes or staff roles, and look-only staff can't change anything, even by accident.
  - Role changes and removals take effect on the user's next request, because roles are never trusted from the JWT.
  - `ADMIN_EMAILS` becomes `SUPER_ADMIN_EMAILS`; the `require_admin` check becomes per-permission dependencies that answer `403 FORBIDDEN_ROLE` to a staff role without the permission (students calling `/admin/*` get the generic `403 FORBIDDEN`); the old `PATCH /admin/users/{id}/role` (`student` | `admin`) action is replaced by the `/admin/staff` endpoints (with `409 LAST_SUPER_ADMIN`); `id_approver_roles` is added to `system_settings`.
  - Each staff role gets its own navigation and mobile tabs, and the staff Home shows the same task-first layout minus what the role can't do.
  - More tests: a permission-matrix test calls every staff endpoint as each role, plus tests for the last-Super-admin rule.
  - **Blocking (decided 2026-12-12, #72):** both Reception admins and Super admins may block courts whenever needed. This replaces the intern's "Super admin only" row. In code it is one line in the role → permission map (`BLOCK_COURTS` for `reception_admin`) plus tests, and the Reception admin Block tab and card (#146, #147).
- **Alternatives considered:**
  - **Keep a single admin role:** rejected. It is simple, but it gives every staff member the power to change rules, block courts, and appoint other admins, and there is no way to give coaches or finance staff look-only access.
  - **Custom per-permission checkboxes for each staff member:** rejected. It is the most flexible, but harder to understand, easy to misconfigure, harder to audit, and needs more UI and tests. Three fixed roles with plain descriptions — the pattern used by GitHub repository roles and Google Workspace admin roles — cover AU's cases; the one real variation (whether Reception admins approve IDs) is handled by `id_approver_roles`.
