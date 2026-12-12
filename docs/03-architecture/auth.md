# Authentication Flow

> Google sign-in uses a **plain GCP OAuth client** — no Firebase ([ADR-004](../05-decisions/ADR-004-google-oauth-gcp.md)). The GCP project is created inside AU's Google Workspace organization with the OAuth consent screen set to **Internal**, so Google itself only allows `@ahduni.edu.in` accounts; the backend domain check below is a second layer.

1. Frontend obtains a Google `id_token` via `@react-oauth/google` (Google Identity Services).
2. `POST /api/v1/auth/google` verifies the token signature and audience (`GOOGLE_CLIENT_ID`) via `google-auth` and strictly rejects any email not ending in `@ahduni.edu.in` or whose `hd` claim is not `ahduni.edu.in` (`403 DOMAIN_RESTRICTED`).
3. **Find or create the user.** The email is compared in lowercase against `users.email`:
   - **A row already exists** — a returning user, or a staff member a Super admin added on Staff & roles (a pre-created row with the role set and no name yet, see [database.md](./database.md)). The role in the database is kept, `full_name` is filled from Google's `name` claim if it is empty, and `last_sign_in_at` is updated. Staff (`super_admin`, `reception_admin`, `view_only`) skip `/onboarding` and the ID check entirely (no ID upload, no `verified_until`) and are routed to the staff Home (`/admin`).
   - **No row, and the email is in `SUPER_ADMIN_EMAILS`** (the bootstrap list; renamed from `ADMIN_EMAILS`) — the user is created with `role = 'super_admin'` and `verification_status = 'APPROVED'`, has no `verified_until`, and skips `/onboarding`.
   - **No row otherwise** — the user is created with `role = 'student'` and `verification_status = 'PENDING'` (with `full_name` populated from Google's `name` claim), and is routed to `/onboarding` until program, admission year, consent, and both ID card photos are submitted.

   `SUPER_ADMIN_EMAILS` is only read when a new row is created. Removing an email from it later does not demote anyone, and role changes made on Staff & roles are never overwritten at sign-in. After the first Super admin exists, staff are added, changed, and removed only on Staff & roles ([api-design.md](./api-design.md)).
4. **Session cookie:** FastAPI sets a signed session JWT (with an explicit `exp` claim controlled by `JWT_EXPIRE_MINUTES`, default `10080` / 7 days) in the `HttpOnly; SameSite=Lax` `au_session` cookie, with `Secure` toggled via `COOKIE_SECURE` (`false` for local HTTP/LAN dev, `true` for HTTPS production). Every sign-in issues a new token and replaces the old cookies ([Sessions](#sessions)). On any `401 UNAUTHENTICATED` response, the React API client clears the TanStack Query cache and redirects cleanly to `/login`.
5. **CSRF (signed double-submit):** Sign-in also sets a non-`HttpOnly` `csrf_token` cookie whose value is signed and bound to the session ([Sessions](#sessions)). The React API client copies it into an `X-CSRF-Token` header on every `POST`/`PATCH`/`DELETE`; the API rejects a missing, mismatched, or wrongly signed token with `403 CSRF_FAILED`. The API additionally checks the `Origin` header against `CORS_ORIGINS` on mutations (including `/auth/google`).
6. **Role and verification status on every request:** The `get_current_user` dependency (`app/auth/dependencies.py`) decodes the `au_session` cookie and loads the user from PostgreSQL on every request; role and `verification_status` come from that row, never from the JWT. Approvals, revocations, expiry, and staff role changes or removals therefore take effect on the very next request, without signing out. Every endpoint checks this role against the permission matrix ([permissions.md](./permissions.md)) and returns `403 FORBIDDEN_ROLE` if a staff role is not allowed (or `403 FORBIDDEN` if a student calls a staff-only endpoint).

## Sessions

Implemented in `app/auth/session.py` (tokens and cookies) and `app/auth/dependencies.py` (`get_current_user`).

**Cookies.** Sign-in (`issue_session`) sets two cookies. Neither has a `Domain` attribute, so both are host-only: the browser sends them only to this exact host, so a sibling `*.ahduni.edu.in` site never receives or reads them and cannot overwrite them. Host-only does **not** stop a sibling site from setting its *own* `au_session` or `csrf_token` for the parent domain (`Domain=ahduni.edu.in`); the browser then sends that copy here too, next to ours ([Cookies planted by sibling sites](#cookies-planted-by-sibling-sites)).

| Cookie | Value | Attributes |
|---|---|---|
| `au_session` | Session JWT | `HttpOnly; SameSite=Lax; Path=/; Max-Age=JWT_EXPIRE_MINUTES×60`; `Secure` when `COOKIE_SECURE=true` |
| `csrf_token` | Signed CSRF token | **Not** `HttpOnly` (the SPA reads it); `SameSite=Lax; Path=/`; same `Max-Age`; `Secure` when `COOKIE_SECURE=true` |

**Session JWT.** Signed with `JWT_SECRET` using `HS256`. Claims: `sub` (the user's UUID), `iat`, `exp` (`iat + JWT_EXPIRE_MINUTES`), `jti` (a random UUID4 hex) and `typ = "session"`. The token carries only ids and times — no role, status, email, or name. Decoding accepts `HS256` only (`alg=none`, `HS512` and every other algorithm are refused), requires `sub`, `iat`, `exp` and `jti`, requires `typ = "session"`, and allows 30 seconds of clock skew on `exp` and `iat`. Any failure is treated as no session.

**CSRF token (signed double-submit).** The `csrf_token` value is `"{nonce}.{sig}"`: `nonce = secrets.token_urlsafe(32)` and `sig` is the unpadded base64url of `HMAC-SHA256(key = HMAC-SHA256(JWT_SECRET, "csrf"), msg = "{jti}.{nonce}")`, where `jti` is the session's `jti`. A token verifies (constant-time compare) only together with the session it was issued for, so a `csrf_token` planted on its own by a sibling `*.ahduni.edu.in` site does not work with the user's real session. It does not help against a sibling that plants a whole session of its own (its own valid `au_session` plus the matching `csrf_token`); see [Cookies planted by sibling sites](#cookies-planted-by-sibling-sites).

**Rotation and expiry.** Every successful sign-in issues a new JWT (new `jti`) and a new CSRF token, replacing the old cookies, which prevents session fixation. There is no sliding refresh in V1: after `JWT_EXPIRE_MINUTES` the user signs in again.

**`get_current_user`.** Reads `au_session`, decodes it, and loads the user by `sub` from PostgreSQL. A missing, invalid, or expired token, more than one `au_session` cookie in the request ([Cookies planted by sibling sites](#cookies-planted-by-sibling-sites)), or a token for a user that no longer exists, returns `401 UNAUTHENTICATED` with the message "Your session has ended. Please sign in again."; that response also clears both cookies and sends `Cache-Control: no-store`. On success it puts the user's id on `request.state.user_id`, so the request's `app.access` log line carries `user_id` ([logging.md](../04-engineering/logging.md)).

**Logout.** `POST /auth/logout` returns `204 No Content` and clears both cookies (empty value, `Max-Age=0`, with the same `Path`, `SameSite` and `Secure` as when they were set) with `Cache-Control: no-store`. It is idempotent: with no session or an invalid one it still returns `204`. The CSRF and `Origin` checks apply to it when a valid session is present.

**Limits.** Sessions are stateless JWTs: logging out removes the cookies from the browser but cannot revoke a stolen token before its `exp`. Staff removal and role changes still take effect at once because roles are read from the database on every request. Rotating `JWT_SECRET` ends every session. A server-side session table is out of scope for V1.

### Cookies planted by sibling sites

Any `*.ahduni.edu.in` site can set cookies for the parent domain (`Domain=ahduni.edu.in`), and the browser sends those to this host as well. The server cannot see cookie attributes, so it cannot tell such a cookie from its own host-only one, and normal cookie parsing silently keeps only the last cookie of a name. A sibling site could therefore plant its own valid session (its `au_session` plus the matching `csrf_token`) and have a signed-in user act in the planter's account (login CSRF).

**Duplicates are refused.** `get_current_user` reads every raw `Cookie` header. If a request carries more than one `au_session` cookie, it returns `401 UNAUTHENTICATED` (clearing our host-only cookies) instead of picking one, so a planted session cannot quietly replace a signed-in user's session.

**What remains:**
- **Lockout.** While a planted `au_session` stays in the browser, every request from a signed-in user is refused, and signing in again does not help, because the API can only clear its own host-only cookies. A sibling site can also sign people out by filling the browser's cookie storage for `ahduni.edu.in` until ours are evicted.
- **Signed-out users.** If the user has no session of their own, the planted session is the only `au_session` sent and is accepted, so the user would be acting in the planter's account (for example, uploading ID photos to it).
- **Possible hardening (needs a decision):** when `COOKIE_SECURE=true`, name the cookies `__Host-au_session` and `__Host-csrf_token`. Browsers refuse a `__Host-` cookie that has a `Domain` attribute, lacks `Secure`, or has a `Path` other than `/`, so a sibling site cannot plant one; that would close both gaps above. It is not done because the frontend reads the `csrf_token` cookie by name, and the names would differ between HTTPS and local HTTP development (`__Host-` requires `Secure`).
