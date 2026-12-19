# Security Review (OWASP ASVS 5.0, Level 2)

Checklist for [#101](https://github.com/falakshah18/au-sports-booking/issues/101): every area of ASVS 5.0 Level 2 that applies to this app, checked against the code, the tests and (where it could be done) a running database, with the evidence next to each result.

> **Note, 17 Dec 2026:** the results below were recorded before the sports office changes of 14 Dec 2026 ([ADR-014](../05-decisions/ADR-014-sports-office-feedback-dec-2026.md)). Rows that name `id_approver_roles`, Reception admin, View only, no-shows, spots or programmes describe features that no longer exist (two staff roles, whole courts); re-run those checks against the new code before sign-off. **Note, 18 Dec 2026:** it also predates the Firebase Hosting + Cloud Run deployment ([ADR-013](../05-decisions/ADR-013-firebase-hosting-cloud-run.md): session cookie `__session`, signed CSRF header without the cookie, `X-Forwarded-For` hops, no nginx in production) and the decisions of 18 Dec 2026 (the Super-admin-only `GET`/`POST /admin/sports` and `PATCH /admin/sports/{id}`, the rules gate `403 TERMS_NOT_ACCEPTED` before `POST /me/onboarding`, no bulk reject). Add rows for them (authorisation of the sports endpoints with `MANAGE_SETUP`, a student calling them, the terms gate) when the review is repeated against the deployed site.

## Sign-off

Left empty on purpose: the reviewer fills this in after the open items below are closed or accepted. Since 17 Dec 2026 any contributor may be the reviewer, including one who wrote the code ([open items, decisions of 17 Dec 2026](../06-open-items.md#decisions-recorded-17-dec-2026), #101); the two risk acceptances below still apply. Nothing in this document is a sign-off.

| Field | Value |
|---|---|
| Reviewer (any contributor, decision of 17 Dec 2026) | |
| Date | |
| Commit SHA reviewed (deployed) | |
| Deployed `APP_VERSION` | |
| Risk acceptance for each remaining `P1`: sports office manager | |
| Risk acceptance for each remaining `P1`: dev lead | |
| AU IT security (only if they offer to look) | |

## What this review covers

| | |
|---|---|
| Reviewed code | branch `feat/101-security-review`, stacked on [#246](https://github.com/falakshah18/au-sports-booking/pull/246) (`feat/30-rate-limiting`); both include `main` at `8d6a904`. Open PRs [#245](https://github.com/falakshah18/au-sports-booking/pull/245) (security headers) and [#244](https://github.com/falakshah18/au-sports-booking/pull/244) (privacy notice, orphan sweep) were read from their branches, not merged into this one. |
| Commit SHA | the head of this branch when it is merged; the reviewer records the deployed one in the sign-off block |
| `APP_VERSION` | not applicable yet: no such variable exists in the app or Compose files on `main` |
| Deployed stack | **none reviewed.** Hosting is now decided (ADR-013) but nothing is deployed, and the UAT VM (#97, #98) does not exist, so every check that needs a running deployment is marked **Unverified** |
| Database checks | a throwaway `postgres:16-alpine` container prepared exactly like production (`deploy/postgres/init/01-roles.sh`, then `alembic upgrade head` as the owner role) |
| Hosting assumptions | At the time of this review hosting was not decided (decision F1, #112; decided 17 Dec 2026, ADR-013). It assumes only what the repository fixes: the Docker Compose stack (`docker-compose.yml`) with nginx as the only published port, PostgreSQL 16 in the stack, and the app reached over HTTPS at one `<APP_HOST>`. Paths such as `/srv/au-sports/.env.production` come from the issue's draft for an AU VM and stand for "the production `.env` on whatever host is chosen". Nothing here depends on a particular provider; every check that does is **Unverified** until the host exists. |

Results: **Pass** (verified, evidence given), **Fail** (a finding), **N/A** (the feature or condition does not exist in this app), **Unverified** (could not be checked here; says what is needed), **Pending** (the code belongs to an open PR that is not on `main`; re-check when it merges).

Evidence is a file or test path (all under `backend/` unless stated). "Ran" means the test passed in this review; see [Commands run](#commands-run).

## Decisions recorded

- **SESS-4 (decided by Naman, 13 Dec 2026):** `JWT_EXPIRE_MINUTES` stays at 7 days. A stolen session cookie therefore stays valid until its `exp`, because JWTs are not revoked server-side (logout only clears the browser's cookies). Accepted residual risk.
  - Mitigations that exist: the role and verification status are read from the database on every request, so removing a staff member or revoking a student applies on their very next request (`tests/integration/test_auth_session.py::test_role_change_is_visible_on_the_next_request_with_the_same_cookie`); the cookie is `HttpOnly`; sign-in rotates the session.
  - **Emergency "sign everyone out" runbook step (decision G35):** rotate `JWT_SECRET` in the production `.env` on the host (wherever hosting puts it, F1; new random value of at least 32 bytes, for example `openssl rand -base64 48`), then `docker compose up -d api worker` so both pick it up. Every existing session token stops verifying and the signed CSRF tokens are derived from the same secret, so all users land on `/login` and sign in again. Nothing else needs changing. The same step is already written in [security.md → Secrets Handling](../04-engineering/security.md#secrets-handling); the ops runbook (#105) must copy it.
- **LOG-2 (decided 13 Dec 2026):** the app role loses `UPDATE`, `DELETE` and `TRUNCATE` on `audit_logs` at the database level. Done in migration `0021`, see LOG-2.
- **#60:** students see co-player **counts** only, never names. See DATA-1.
- **AUTH-3 (decision G34, 13 Dec 2026):** a test sign-in mode that skips Google's check is allowed in development and test only, and the app must refuse to start with it in production. #83 adds it as `AUTH_TEST_MODE` (`test:<email>:<Full Name>` tokens on the normal `POST /auth/google`, `backend/app/auth/test_mode.py`): `AppConfig` refuses it unless `APP_ENV` is `development` or `test`, `create_app` checks again and imports the test verifier only when the flag is on, and the frontend form is behind `import.meta.env.DEV` (CI greps `dist/` for "Developer sign-in"). `tests/unit/test_no_other_way_in.py` still fails the day a login-like route or a fake verifier reaches a production app.
- **Reviewer and risk acceptance (decision G37, relaxed 17 Dec 2026):** G37 asked for a reviewer who did not write the code under review; since 17 Dec 2026 any contributor may review and sign (#101). Each remaining `P1` needs a written risk acceptance signed by the sports office manager and the dev lead (the sign-off block above).
- **Rate limits (decisions G38, F9, H9):** nginx keeps #30's generous per-IP values because students share one campus IP; the app adds strict limits per signed-in user (uploads, booking create, and cancel / staff override / no-show when those routes merge), keyed by user id, so one student can't block others behind that IP.

## Findings

Severity: `P0` = a student or outsider could exploit it, or ID photos or personal data could leak; `P1` = anything else.

| ID | Check | Severity | Status |
|---|---|---|---|
| F-1 | LOG-2: the app role held `UPDATE` and `DELETE` grants on `audit_logs` (only the append-only trigger stopped it) | P1 | **Fixed** in this PR (migration `0021`, `01-roles.sh`, test) |
| F-2 | CFG-3: containers did not set `no-new-privileges` | P1 | **Fixed** in this PR (`docker-compose.yml`, test) |
| F-3 | API-5: the per-user limits for uploads and booking were defined in #246 but not attached to `POST /me/onboarding` and `POST /bookings` | P1 | **Fixed** (in the #246 audit, which this branch contains): attached with `requires=` so only admitted students are counted, per user id (H9). Cancel and override limits join when those routes exist; a test fails until they do |
| F-7 | API-5: the sign-in limit per IP was counted before the token check, so one person on the shared campus IP sending 300 junk tokens in 5 minutes locked every student out of sign-in | P1 | **Fixed** in the #246 audit: only refused attempts (`401`/`403`) count per IP and a valid AU token is never refused for its address (`tests/integration/test_rate_limit.py::test_a_campus_ip_over_its_budget_still_lets_a_valid_sign_in_through`) |
| F-8 | API-5: the per-booking override counter could be burnt by a signed-out caller or a student, and other spellings of one booking id (upper case, no hyphens) were separate counters | P1 | **Fixed** in the #246 audit (`::test_a_booking_counter_cannot_be_burnt_by_the_signed_out_or_a_student`, `::test_spellings_of_one_booking_id_share_one_counter`) |
| F-4 | AUTH-1: unverified Google email answers `401 UNAUTHENTICATED`, not `403 DOMAIN_RESTRICTED` as the issue text says | Info | No change: the domain refusal is `403`; the unverified-email refusal is a failed sign-in by design (`tests/integration/test_google_sign_in.py::test_refused_sign_in_creates_no_row_and_sets_no_cookie`) |
| F-5 | LOG-3: `FORBIDDEN` / `FORBIDDEN_ROLE` have no dedicated security log line; they appear only in the access log (status 403, `user_id`, `client_ip`, route template) | Info | Accepted: the access log is enough to find them. Add a dedicated line only if ops (#100) wants alerts |
| F-6 | #245 and #246 both edit `deploy/nginx/conf.d/default.conf` (different lines), and #246 changes the same `limit_req` values #245 left alone | Info | Whichever merges second must resolve the conflict by hand |

No open `P0` finding. No open `P1` finding in code once this PR merges; the `P1`/`P0` risk that remains is the **Unverified** deployment checks below, which cannot be closed before a deployment exists.

### Review of 19 Dec 2026 (branch `audit/security`, on #305)

Looked again at what changed since: the Cloud Scheduler wake-up (`POST /internal/tick`, ADR-016), the service worker (ADR-015), the Firebase / Cloud Run deployment scripts, the privacy contact setting, `/admin/sports`, the rules gate and the two-role staff scope (ADR-014). Dependency scans: `pip-audit` (runtime and dev) and `pnpm audit` (prod and full) report no known vulnerability. The tick route checks signature, audience, issuer, the one service account and `email_verified`, skips only CSRF, and answers nothing useful to anyone else; nothing to fix there.

| ID | Check | Severity | Status |
|---|---|---|---|
| F-9 | The api's runtime service account could read `migration-database-url` (the owner role) from Secret Manager, so a compromise of the public api would give DDL rights | P1 | **Fixed**: the migrate job runs as its own `sports-migrate` account, the only one with that secret; `setup.sh` takes the runtime account's old grant back (`tests/unit/test_gcp_deploy_scripts.py`). Run `setup.sh` once more on the live project |
| F-10 | Staff changes made by an Admin were audited as `super_admin` (hard-coded since before ADR-014) | P1 | **Fixed** (`tests/integration/test_admin_staff_scope.py`) |
| F-11 | `AUTH_TEST_MODE` was refused only by `APP_ENV`, which defaults to `development` | P1 | **Fixed**: also refused whenever `K_SERVICE` is set (Cloud Run) (`tests/unit/test_auth_test_mode.py`) |
| F-12 | `deploy.sh` built the SPA from the deployer's local `.env` files without pinning `VITE_API_BASE_URL` and skipped `pnpm check:dist` | P1 | **Fixed** (`test_deploy_sh_builds_the_spa_with_a_relative_api_and_checks_dist`) |
| F-13 | Signing in did not clear the previous person's cached queries (another tab on a shared PC); the unreachable mock sign-in button shipped in the bundle | P1 | **Fixed** (`useGoogleSignIn.test.tsx`; `check:dist` marker `mock-google-id-token`) |
| F-14 | `firebase.json` sends the SPA's headers on `**`, which may include the `/api/**` rewrite: if Hosting replaces the api's `Cache-Control: no-store, private` with `no-cache`, ID photos and personal JSON may be stored in the browser's disk cache | P1 | **Unverified**: check the live headers of `/api/v1/health` and an ID photo; if replaced, give `/api/**` its own `no-store` block |
| F-15 | `sw.js` caches any successful same-origin `/assets/` answer: Hosting answers a missing asset with `index.html` (`200`), which is then kept under a `.js` name; the `/api` check compares the raw path (`/%61pi/...`) | Info | Open (reliability and defence in depth, not a leak: the worker never sees other sites' requests). Cache only non-HTML answers and skip any `no-store` answer |
| F-16 | Dependabot alerts are switched off for the repository, while this document and security-scanning.md count on them for dev dependencies, images and actions | Info | Open: switch them on in the repository settings |
| F-17 | Cloud Run's own request log keeps full URLs, so staff search terms (`?q=` on users, history, Activity log) can hold a student's name or email for the log's retention | Info | Open: decide with #100 (log retention or an exclusion filter) |
| F-18 | Accounts are found by email, not Google's `sub`; a reused AU address would inherit the old account | Info | Open: needs a decision (ask AU IT whether addresses are ever reused; storing `sub` would need a migration) |

## Checklist

### V6 / V10 Authentication and OAuth

| ID | Check | Result | Evidence |
|---|---|---|---|
| AUTH-1 | Google ID token verified server-side (signature, `aud`, issuer, `exp`, `email_verified`, `hd`, `@ahduni.edu.in`) | **Pass** | `app/auth/google.py` (`google-auth` `verify_oauth2_token`, both issuers, 10 s skew); `app/services/auth.py::is_au_account` (exactly one `@`, ASCII only, domain and `hd` both `ahduni.edu.in`). Ran: `tests/unit/test_google_verifier.py::test_invalid_tokens_are_refused` (wrong-aud, no-aud, wrong-iss, expired, not-yet-valid, no-exp, other key, alg-none, truncated), `::test_both_google_issuers_are_accepted`, `::test_email_verified_must_be_the_boolean_true`; `tests/unit/test_google_sign_in.py::test_other_accounts_fail`; `tests/integration/test_google_sign_in.py::test_refused_sign_in_creates_no_row_and_sets_no_cookie`, `::test_real_google_auth_verification_end_to_end`. Non-AU account is `403 DOMAIN_RESTRICTED`; see F-4 for the unverified-email status |
| AUTH-2 | Own Google OAuth client; production client lists only `https://<APP_HOST>` | **Unverified** | Needs the Google Cloud console and the deployed host (#83, #97). `AppConfig` already refuses a `GOOGLE_CLIENT_ID` that is not `*.apps.googleusercontent.com` in production (`app/core/config.py`) |
| AUTH-3 | No other way in: no dev/test login route; no MSW code in the bundle; test mode refuses production | **Pass** (route list, code) / **Unverified** (built bundle) | Route list under production settings: only `POST /auth/google` and `POST /auth/logout` under `/auth`, no login-like route, the real verifier and no overrides (ran: `tests/unit/test_no_other_way_in.py`). Tests replace the verifier with `app.dependency_overrides[get_google_verifier]`, and a production app never imports the `AUTH_TEST_MODE` verifier (`app/auth/test_mode.py`, #83); `AUTH_TEST_MODE=true` with `APP_ENV=production` fails at start-up (`tests/unit/test_config.py`, `tests/unit/test_auth_test_mode.py`). Frontend: mocks load only through a dynamic import behind `import.meta.env.DEV` (`frontend/src/main.tsx`), tested by `frontend/src/lib/env.test.ts` ("a production build never mocks"). The production bundle was **not built** here (no `node_modules`); run `pnpm build` and grep `dist/` for `msw` before launch (#98) |
| AUTH-4 | `SUPER_ADMIN_EMAILS` applies only when a new account is created | **Pass** | Ran: `tests/integration/test_super_admin_bootstrap.py::test_removing_the_email_later_demotes_nobody`, `::test_a_listed_email_that_is_already_a_student_stays_a_student`, `::test_a_role_changed_on_staff_and_roles_stays_at_sign_in`, `::test_a_second_sign_in_writes_no_second_audit_row` |

### V7 / V9 Sessions and tokens

| ID | Check | Result | Evidence |
|---|---|---|---|
| SESS-1 | JWT decoded with a pinned algorithm, `exp` required, secret at least 32 bytes; tampered or `alg: none` is `401` | **Pass** | `app/auth/session.py::decode_session_token` (`algorithms=["HS256"]`, required `sub iat exp jti`, `typ` checked). `AppConfig` refuses a `JWT_SECRET` under 32 characters or a placeholder in production (`app/core/config.py`). Ran: `tests/unit/test_session.py::test_alg_none_token_is_rejected`, `::test_hs512_token_with_the_right_secret_is_rejected`, `::test_tampered_token_is_rejected`, `::test_token_missing_a_required_claim_is_rejected`; `tests/integration/test_auth_session.py::test_tampered_cookie_is_unauthenticated`. That the production secret is random is CFG-2 |
| SESS-2 | Cookies: session `HttpOnly; Secure; SameSite=Lax; Path=/`; `csrf_token` `Secure; SameSite=Lax` | **Pass** | `app/auth/session.py::_set_session_cookies` and `_set_csrf_cookie` (host-only, no `Domain`). `COOKIE_SECURE` must be `true` in production (`AppConfig`). Ran: `tests/unit/test_session.py::test_issue_session_sets_both_cookies_exactly`; `tests/integration/test_google_sign_in.py::test_cookies_are_secure_when_cookie_secure_is_on`. The live `Set-Cookie` over HTTPS is **Unverified** until deployment |
| SESS-3 | Logout clears both cookies; role and status come from the database on every request | **Pass** | Ran: `tests/integration/test_auth_session.py::test_logout_signs_the_client_out`, `::test_role_change_is_visible_on_the_next_request_with_the_same_cookie`, `::test_verification_change_is_visible_on_the_next_request`, `::test_token_for_a_deleted_user_is_unauthenticated`; `tests/unit/test_session.py::test_clear_session_expires_both_cookies_with_the_same_attributes` |
| SESS-4 | 7-day expiry kept; "sign everyone out" = rotate `JWT_SECRET`; both documented | **Pass** | Decision and runbook step above; also [security.md](../04-engineering/security.md#secrets-handling) and [auth.md § Sessions](../03-architecture/auth.md). The ops runbook (#105) does not exist yet and must repeat it |

### V8 Authorization

| ID | Check | Result | Evidence |
|---|---|---|---|
| AUTHZ-1 | Role-matrix test and the "admin route missing from the table" test run in CI and pass | **Pass** | `tests/authz/test_role_matrix.py::test_role_matrix`, `::test_every_admin_route_is_in_the_table`, `::test_table_covers_every_permission_and_role`; app refuses to start with an unprotected `/admin` route (`app/main.py::assert_admin_routes_protected`). Ran. They run in the `backend` CI job |
| AUTHZ-2 | Manual check on the deployed stack with real sessions | **Unverified** | Needs the UAT stack. The role matrix (AUTHZ-1) covers every existing `/admin/*` route × 4 roles in tests. `/admin/blocks` reached `main` with #232 (15 Dec) and is in the role matrix; the other routes named in the issue do not exist on `main` yet (`/admin/bookings/{id}/override`, `DELETE /admin/users/{id}/id-card`, `POST /bookings/{id}/cancel`, `GET /me/bookings`; open PRs #224, #227, #229 and others): re-check each when it merges |
| AUTHZ-3 | Removing `reception_admin` from `id_approver_roles` applies on the next request; removing `super_admin` is refused (`400 INVALID_SETTINGS`) | **Pass** | Ran: `tests/authz/test_id_approver_roles.py::test_removing_reception_admin_applies_on_the_next_request_with_the_same_cookie`, `::test_the_validator_rejects_anything_else_with_invalid_settings`, `::test_the_check_rejects_a_direct_bad_update`, `::test_every_id_route_requires_review_ids_and_nothing_else` |
| AUTHZ-4 | IDOR: other student's booking cancel is `404`; photo stream for a staff id, a student without photos or a random UUID is `404`; malformed ids rejected with the envelope | **Pass** (photos) / **Pending** (cancel) | Ran: `tests/integration/test_admin_id_photos_attacks.py` (all), `tests/integration/test_admin_id_photos.py::test_a_non_uuid_id_is_not_served`. Booking cancel is not on `main` (#224) |
| AUTHZ-5 | Last Super admin protection, including two demoting each other in parallel | **Pass** | Ran: `tests/integration/test_admin_staff_concurrency.py::test_parallel_mutual_demotions_leave_one_super_admin`, `::test_parallel_mutual_removals_leave_one_super_admin`, `::test_three_super_admins_stepping_down_at_once_leave_exactly_one`; `tests/integration/test_admin_staff_attacks.py::test_the_last_super_admin_cannot_be_demoted_to_any_role_or_removed` |
| AUTHZ-6 | Frontend `can()` agrees with the server's permissions for every role | **Pass** (server side ran) / **Unverified** (frontend run) | `docs/03-architecture/role-permissions.json` is the shared map. Ran: `tests/unit/test_role_permissions_json.py` (`test_role_permissions_equal_the_backend_map`, `::test_frontend_names_cover_every_permission`, `::test_id_approver_settings_match_the_backend`). The frontend side is `frontend/src/auth/permissions.test.ts`; `node_modules` is not installed here, so it was not run in this review (it runs in the `frontend` CI job) |

### V1 / V2 Encoding, validation and business logic

| ID | Check | Result | Evidence |
|---|---|---|---|
| VAL-1 | Bodies and queries go through Pydantic; staff `PATCH` bodies reject unknown fields; roles, statuses and actions are enums | **Pass** | Every request schema in `app/schemas/*.py` has `ConfigDict(extra="forbid")` (grep: 12 files); enums in `app/models/enums.py`. Ran: `tests/integration/test_bookings_api.py::test_a_large_unknown_field_is_refused_without_echoing_it`, `::test_client_cannot_send_server_derived_fields`, `tests/integration/test_admin_settings_attacks.py` |
| VAL-2 | No SQL built from strings | **Pass** | `grep -rnE "text\(\|\.execute\(\|exec_driver_sql" app` finds only constant `text("SELECT 1")`, `server_default`/index-predicate literals in models and the SQLAlchemy `insert()`/`delete()` in `app/core/rate_limit.py`; no f-string, `%` or `.format` reaches `text(` or `execute(` |
| VAL-3 | Booking rules enforced on the server only; `spot_no` never sent; slot must match; concurrency suite passes | **Pass** | `BookingCreate` has `extra="forbid"` and no `spot_no` (`app/schemas/booking.py`). Ran: `tests/integration/test_bookings_api.py::test_client_cannot_send_server_derived_fields`, `::test_invalid_windows`, `::test_windows_that_are_almost_a_slot_are_refused`; `tests/concurrency/` (all) |
| VAL-4 | CSV/XLSX formula injection in History export | **Pending** | The export is not on `main`. Open PR #233 neutralises cells starting `=`, `+`, `-`, `@`, tab and carriage return in `csv_chunks`/`xlsx_file` (read from the PR diff, not run). Re-check on merge with a student named `=HYPERLINK("https://example.com","x")` |
| VAL-5 | Email templates escape names and reasons; no `dangerouslySetInnerHTML` | **Pass** | `grep -rn "dangerouslySetInnerHTML\|innerHTML" frontend/src` returns nothing. Ran: `tests/unit/test_email_templates_77.py::test_cancel_escapes_html_and_leaks_no_ids` (see Known flaky tests) |

### V5 File handling (ID photos)

| ID | Check | Result | Evidence |
|---|---|---|---|
| FILE-1 | nginx 15M; API rejects over 5 MB and non-image **by content** | **Pass** | `deploy/nginx/conf.d/default.conf` (`client_max_body_size 15m` only on `/api/v1/me/onboarding`, `1m` elsewhere); `app/services/id_card_images.py` (`MAX_FILE_BYTES`, magic-byte `sniff_format`, `pillow-heif`). Ran: `tests/unit/test_id_card_image_attacks.py::test_exactly_5_mib_is_accepted`, `::test_a_magic_that_lies_about_the_content_is_refused`, `::test_html_and_svg_with_an_image_name_are_refused`; `tests/integration/test_onboarding_upload.py::test_the_filename_and_content_type_are_ignored` |
| FILE-2 | Decompression-bomb guards | **Pass** (with one gap) | `app/services/id_card_images.py`: `Image.MAX_IMAGE_PIXELS = 50_000_000`, header size checked before decode, `DecompressionBombWarning` made an error, `register_heif_opener()`, `exif_transpose` before metadata is dropped, decode in a bounded `CapacityLimiter`. Ran: `tests/unit/test_id_card_images.py::test_just_over_the_pixel_limit_is_refused`, `::test_declared_huge_heic_is_refused_before_decoding`, `tests/unit/test_id_card_image_attacks.py::test_over_twice_the_limit_is_refused` (20000×6000), `::test_a_ztxt_zip_bomb_is_refused_or_ignored_without_inflating_it`. Gap: no test uses the issue's exact 30000×30000 PNG; the 20000×6000 and 7100×7100 cases exercise the same two branches |
| FILE-3 | Stored files are WebP without EXIF/GPS, random UUID names, outside any nginx root, no `location` serves the volume | **Pass** (code, tests) / **Unverified** (`exiftool` on a stored file) | Ran: `tests/integration/test_onboarding_upload.py::test_exif_gps_is_stripped_and_the_photo_is_upright`, `tests/unit/test_id_card_files.py::test_every_write_gets_a_new_random_name`. The `id_cards` volume is mounted only into `api` (`docker-compose.yml`); the nginx image has no mount of it and no `location` for it. `exiftool` on a deployed file needs the UAT stack |
| FILE-4 | Photo stream headers, approvers only; "Delete ID photos" removes the files | **Pass** (stream) / **Pending** (delete) | `app/api/v1/admin_id_photos.py`: `image/webp`, `Cache-Control: no-store, private`, `X-Content-Type-Options: nosniff`, `REVIEW_IDS` only. Ran: `tests/integration/test_admin_id_photos.py::test_approver_gets_the_stored_bytes_with_no_cache_headers`, `tests/authz/test_id_approver_roles.py::test_every_id_route_requires_review_ids_and_nothing_else`. The delete endpoint is not on `main`; the deletion procedure is in open PR #244 |
| FILE-5 | A failed re-upload keeps old photos; old files deleted only after commit; orphan sweep | **Pass** (upload) / **Pending** (sweep) | `app/services/onboarding.py` (write, commit, then delete old). Ran: `tests/integration/test_onboarding_upload.py::test_a_database_failure_deletes_the_new_files_and_keeps_the_old_ones`, `::test_a_failed_delete_of_old_files_does_not_fail_the_upload`, `tests/integration/test_onboarding_attacks.py::test_a_failed_second_write_removes_the_first_file`. The daily orphan sweep is in open PRs #220 and #244 and not on `main`; "check the sweep's latest run" needs the deployed worker |

### V4 API, CSRF, CORS and rate limits

| ID | Check | Result | Evidence |
|---|---|---|---|
| API-1 | Signed double-submit CSRF on every mutation except `POST /auth/google`, `hmac.compare_digest`, `Origin` on all mutations | **Pass** | `app/middleware/csrf.py` (deny by default; only `("POST", "/api/v1/auth/google")` skips the token, never the Origin check; `MACHINE_ROUTES` = only Cloud Scheduler's `POST /api/v1/internal/tick`, which takes no cookie and checks a Google-signed token, ADR-016, `test_machine_routes_are_exactly_the_scheduler_wake_up`); `app/auth/session.py::verify_csrf_token` uses `hmac.compare_digest`. Ran: `tests/unit/test_csrf.py` (`test_token_exempt_list_is_exactly_sign_in`, `::test_google_sign_in_is_refused_from_a_bad_origin`, `::test_every_mutating_method_needs_the_token`, `::test_unknown_methods_are_treated_as_mutations`), `tests/unit/test_csrf_attacks.py`, `tests/integration/test_csrf_session.py` |
| API-2 | CORS: no wildcard; credentials only for the app origin | **Pass** | `AppConfig` rejects `*` and, in production, any non-`https` or non-exact origin (`app/core/config.py::_validate_origin`); `CORSMiddleware` allows only `CORS_ORIGINS` and the listed methods and headers (`app/main.py`). Ran: `tests/unit/test_config.py` (CORS cases) |
| API-3 | `/docs`, `/redoc`, `/openapi.json` disabled in production | **Pass** | `app/main.py` (`openapi_url`, `docs_url` are `None` in production, `redoc_url=None`). Ran: `tests/unit/test_app.py::test_openapi_and_docs_disabled_in_production` |
| API-4 | Errors never leak stack traces, SQL or echoed input; `{error_code, message}` envelope | **Pass** (tests) / **Unverified** (UAT stack) | Ran: `tests/integration/test_db_error_http.py::test_a_check_violation_is_the_500_envelope_without_database_text`, `tests/unit/test_errors.py::test_unhandled_exception_does_not_reraise_and_keeps_cors_headers`, `tests/integration/test_bookings_api.py::test_a_large_unknown_field_is_refused_without_echoing_it`. Forcing a `500` and `422` on the deployed stack needs UAT |
| API-5 | nginx `limit_req` and per-user throttles return `429 RATE_LIMITED` | **Pass** (code, tests) / **Pending** (cancel, override) / **Unverified** (load test) | PR #246: `deploy/nginx/nginx.conf` (`limit_req_zone`, `limit_req_status 429`), `deploy/nginx/conf.d/default.conf` (`error_page 429 = @rate_limited`, JSON body), `app/core/rate_limit.py`. `booking_create` on `POST /bookings` and `onboarding_upload` on `POST /me/onboarding`, per student (F-3); sign-in per email and, for refused attempts only, per IP (F-7). Ran: `tests/integration/test_rate_limit.py` (two students on one IP, refused callers never counted, booking-id spellings, spoofed `X-Forwarded-For`, concurrent burst, clock edges, fail closed, every route in #30's table carries its limits), `tests/unit/test_nginx_rate_limits.py` (zones, bursts, JSON 429 body, `X-Forwarded-For $remote_addr`). Cancel and override limits need those routes (open PRs). "Normal use behind campus NAT is never throttled" is the load test (#102), not run |

### V3 Web frontend: headers and CSP (values from #245, not merged)

| ID | Check | Result | Evidence |
|---|---|---|---|
| HDR-1 | CSP on the SPA, no `'unsafe-inline'`/`'unsafe-eval'` in `script-src`; extra sources justified | **Pending** | #245 `deploy/nginx/conf.d/security-headers.inc`: `default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client; style-src 'self' https://accounts.google.com/gsi/style; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`. Matches the issue's starting point; the only addition is `worker-src 'self' blob:` for the image-compression worker. The header was read, not served. Browser check (Chrome, Google sign-in works, no CSP violations) is **Unverified** |
| HDR-2 | HSTS, `nosniff`, `Referrer-Policy`, `COOP`, `X-Frame-Options`, `Permissions-Policy` | **Pending** | #245 `security-headers.inc`: HSTS `max-age=31536000` only behind `X-Forwarded-Proto: https`, `nosniff`, `DENY`, `strict-origin-when-cross-origin`, `same-origin-allow-popups`, `Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()`; API headers in `app/middleware/security_headers.py`. `camera=(self)` is wider than the issue's default: confirm the photo step uses `getUserMedia`, otherwise tighten it to `camera=()` |
| HDR-3 | No third-party requests; image-compression worker self-hosted | **Pending** / **Unverified** | #245 `frontend/src/features/onboarding/imagePipeline.ts` sets `libURL` to the app's own origin. Fonts are self-hosted (`@fontsource` imports in `frontend/src/main.tsx`, ADR-010). The DevTools network check on `/login`, `/onboarding/photos`, `/book`, `/admin/today` needs a browser on the deployed stack |
| HDR-4 | API JSON `Cache-Control: no-store`; hashed assets long-cached; `index.html` `no-cache` | **Pass** (nginx on `main`) / **Pending** (API default) | `deploy/nginx/conf.d/default.conf`: `/assets/` `public, max-age=31536000, immutable`, `/index.html` `no-cache`. Student and auth routes set `no-store` themselves (`app/api/v1/slots.py`, `bookings.py`, `app/auth/dependencies.py::NO_STORE`); #245 adds `no-store` as the default for every API response |
| HDR-5 | OWASP ZAP baseline scan has no unresolved High/Medium | **Unverified** | Needs the deployed HTTPS host (#97) |

### V12 Communication

| ID | Check | Result | Evidence |
|---|---|---|---|
| TLS-1 | testssl.sh output attached; internal traffic on the Docker network; SMTP verifies certificates | **Unverified** (TLS) / **Pass** (rest) | testssl.sh needs the deployed host (#97). Only `nginx` publishes a port in `docker-compose.yml` (the dev override adds `db` and `api` ports for development only). SMTP: `app/services/email/smtp.py` uses `ssl.create_default_context()` for both STARTTLS and SSL, and `AppConfig` refuses `SMTP_SECURITY=none` in production |

### V11 / V13 Cryptography and configuration

| ID | Check | Result | Evidence |
|---|---|---|---|
| CFG-1 | Secrets only in `/srv/au-sports/.env.production` (600) and `/etc/au-sports/*`; none in git or images | **Unverified** (file modes) / **Pass** (repo, images by config) | File modes need the VM. Repo: gitleaks runs on every PR and weekly (`.github/workflows/security.yml`, `docs/07-operations/security-scanning.md`). Images: `.dockerignore` excludes `.env*` for the backend and the nginx build context sends only its Dockerfile and frontend inputs (`.dockerignore`). `docker history --no-trunc` on built images was not run |
| CFG-2 | `JWT_SECRET`, DB and restic passwords random, ≥ 32 bytes, unique per environment; load-test secrets rotated | **Unverified** | Deployment values; the app only enforces length and "not a placeholder" in production (`app/core/config.py`) |
| CFG-3 | Non-root containers with `no-new-privileges`; only nginx publishes ports; `server_tokens off`; debug off | **Pass** (after F-2) | `backend/Dockerfile` (`USER app`, uid 10001), `deploy/nginx/Dockerfile` (`USER 101`), `db` runs the official image's own unprivileged `postgres` user; `docker-compose.yml` now sets `security_opt: no-new-privileges:true` on all five services (F-2; ran `tests/unit/test_compose_env.py::test_every_service_runs_with_no_new_privileges`; the official `postgres:16-alpine` image was also started with the option); `server_tokens off` in `deploy/nginx/nginx.conf`; FastAPI is built without `debug=` and docs are off in production (API-3) |
| CFG-4 | App DB role is not a superuser and cannot write the migration-version table; Postgres logs do not print parameter values | **Pass** | Ran against the production-like database: `tests/integration/test_db_privileges.py::test_roles_are_plain_login_roles_with_app_timeouts`, `::test_app_role_cannot_rewrite_the_migration_version`. In the same database `SHOW log_parameter_max_length_on_error` is `0`, `log_statement` is `none` and `01-roles.sh` keeps its password statements out of the log. A production `postgresql.conf` that raised `log_parameter_max_length_on_error` would need re-checking |
| CFG-5 | Dependencies locked; no open High/Critical, or exceptions with an expiry | **Pass** (config) / **Unverified** (current scan state) | `backend/uv.lock`, `frontend/pnpm-lock.yaml`; `.github/workflows/security.yml` (`python-deps`, `frontend-deps`, `images`, `secrets`) with dated exceptions (`.github/scripts/scan-exceptions.sh`). The last run on `main` was not looked up here (ARCH-1) |

### V14 Data protection

| ID | Check | Result | Evidence |
|---|---|---|---|
| DATA-1 | Student-facing responses contain counts only (#60) | **Pass** | `app/schemas/booking.py` declares every field explicitly, with `booked_count`/`spots_left`/`capacity` and no person field. Ran: `tests/integration/test_slots_api.py::test_response_never_names_other_students` (name, email and id of three co-players absent, exact key sets), `::test_my_booking_id_is_never_another_students`; **new** `tests/integration/test_bookings_api.py::test_response_never_names_the_other_students_in_the_slot` (`POST /bookings` with three co-players); **new** `tests/unit/test_student_response_privacy.py` walks every student-facing model's fields and fails if one looks like a name, email or person id. `GET /me/bookings` (#225) joins this list when it merges |
| DATA-2 | ID photos only for approvers; off-VM backups encrypted (#99); logs free of personal data (#100); deletion procedure works (#103) | **Pass** (approvers) / **Unverified** (rest) | Approvers: FILE-4. Access log carries user id and route template, never emails or query strings (`app/core/logging.py`; nginx logs `$uri` only, `deploy/nginx/nginx.conf`). Backups (#99), the log review (#100) and the deletion run (#103, open PR #244) need their own evidence |
| DATA-3 | No tokens or personal data in `localStorage`/`sessionStorage`; query cache cleared on logout and `401` | **Pass** | `grep -rn "localStorage\|sessionStorage" frontend/src` (non-test): the onboarding step-1 draft (programme id and two years only) in `sessionStorage`, cleared on submit, sign-out and session end (`frontend/src/features/onboarding/draft.ts`); a staff "new here" flag keyed by user id (`NewHereHint.tsx`); development-only mock persona and clock (`frontend/src/mocks/`). No token, cookie or name. `queryClient.clear()` on sign-out (`frontend/src/auth/SessionProvider.tsx`) and `removeQueries` when the session ends (`useSessionEvents.ts`). Frontend tests not run here (no `node_modules`) |

### V16 Logging and errors

| ID | Check | Result | Evidence |
|---|---|---|---|
| LOG-1 | Every staff mutation writes an `audit_logs` row with before/after values | **Pass** | `app/main.py` refuses an unprotected admin route; ran `tests/unit/test_audit_route_metadata.py::test_every_mutating_admin_route_declares_its_audit_actions` (each mutating `/admin/*` route declares its audit actions), plus per-endpoint row assertions in `tests/integration/test_admin_*.py`, `tests/integration/test_audit_service.py` and `tests/integration/test_outbox_audit_transaction.py` (row commits or rolls back with the change) |
| LOG-2 | `audit_logs` append-only for the app: no UPDATE/DELETE code paths and no `UPDATE`/`DELETE` grant; scrubbing only via a `SECURITY DEFINER` function | **Pass** (after F-1) | See [LOG-2 details](#log-2-details) |
| LOG-3 | Security events logged with `user_id`/IP and without emails | **Pass** (with F-5) | Domain, token and unverified refusals: `app/services/auth.py::_log_refused` (outcome only; never the token, claims or email). CSRF failures: `app/middleware/csrf.py` (reason, sanitised origin; `tests/unit/test_csrf.py::test_failure_is_logged_with_a_reason_and_no_secrets`). Rate limits: `app/core/rate_limit.py` (limit name, key type, `user_id`; `tests/integration/test_rate_limit.py::test_429_log_has_limit_and_key_type_but_no_email`). Every request: `AccessLogMiddleware` (`user_id`, `client_ip`, route template, status; `tests/integration/test_auth_session.py::test_access_log_carries_the_user_id`). `FORBIDDEN`/`FORBIDDEN_ROLE` are in the access log only (F-5) |

#### LOG-2 details

- **App and tests never change or delete `audit_logs`.** `grep` of `backend/app` finds no `UPDATE`/`DELETE`/`TRUNCATE` on the table (the write path is `app/repositories/audit_logs.py::add_audit_log`, insert only); `tests/unit/test_audit_log_writes.py` pins that with a pattern over the sources. The only tests that run `UPDATE`/`DELETE` on it are the ones asserting it is refused (`test_audit_logs_table.py`, `test_audit_service.py`, `test_db_privileges.py`) and one cleanup `DELETE FROM audit_logs` in `tests/integration/test_migrations.py` (line 179; it runs on the test database, not as the app role). There is no retention or cleanup job touching it on `main`; the open #151 deletion job (#218) only reads and inserts audit rows (read from its diff).
- **Role setup found.** The repo already has two roles (`deploy/postgres/init/01-roles.sh`): an owner role that runs Alembic and the seed, and a separate least-privilege app role (`DB_APP_USER`) that `api` and `worker` use. So no new role was needed.
- **Fix.** Migration `0021_audit_logs_app_role_append_only` revokes `UPDATE`, `DELETE` and `TRUNCATE` on `audit_logs` from every role except the table owner, reading the grantees from the table's ACL (the same technique as `0011` for `alembic_version`, so it does not depend on the role's name). `01-roles.sh` re-applies the `REVOKE` after its "grant row access on every existing table" step, so a re-run (password rotation) cannot undo it. Checked by hand: granting `UPDATE, DELETE` to the app role, then re-running the script, left the app role with `INSERT` and `SELECT` only.
- **Test.** `tests/integration/test_db_privileges.py::test_app_role_holds_only_insert_and_select_on_audit_logs` asserts the grants and that a `DELETE` fails with `permission denied` (not the trigger's message); `::test_app_role_cannot_change_audit_logs_even_when_no_row_matches` (UPDATE/DELETE matching no row, TRUNCATE, `SELECT … FOR UPDATE`: all `42501`); `::test_the_owner_keeps_update_on_audit_logs_for_a_security_definer_scrub`; `tests/integration/test_migration_0021.py` (grants to PUBLIC revoked too, owner keeps them, downgrade restores nothing, re-upgrade harmless). CI re-runs `01-roles.sh` after migrating, then these tests run, so a re-run cannot undo the REVOKE.
- **Migration numbering.** `main` has #218's `0018_anonymise_student_identity` and #219's `0019_users_allow_reupload`; #246 adds `0020_rate_limit_counters`; this PR adds `0021` on top of it. If another migration lands first, renumber (change `revision`, `down_revision`, the file name and the references in `database.md`/`security.md`/`01-roles.sh`).
- **Compatibility with #151 (#218, now on `main`).** #218 adds `anonymise_student_identity(uuid)`, a `SECURITY DEFINER` function owned by the owner role, and lets the trigger accept one details-only `UPDATE` made as the owner. This `REVOKE` touches only non-owner roles, and #218 grants `EXECUTE` to the roles that hold `INSERT` on `audit_logs` (kept here), so the two merge in either order; `test_the_owner_keeps_update_on_audit_logs_for_a_security_definer_scrub` pins the part this PR controls, and #218's own tests (`test_audit_identity_scrub.py`, `test_purge_personal_data*.py`, `test_migration_anonymise_identity.py`) pass with the `REVOKE` in place.

### V15 Architecture and supply chain

| ID | Check | Result | Evidence |
|---|---|---|---|
| ARCH-1 | Dependency, secret and image scanning (#108) green on `main` | **Unverified** | The workflow exists (`.github/workflows/security.yml`, documented in `docs/07-operations/security-scanning.md`); whether the latest `main` run is green was not looked up in this review. Check the Actions tab |
| ARCH-2 | Venue row lock and partial unique indexes proven by #59 and the load test (#102) | **Pass** (#59) / **Unverified** (#102) | Ran: `tests/concurrency/` (all, including `test_booking_races.py`, `test_lock_interplay.py`, `test_backstops_and_soak.py`); `tests/integration/test_bookings_api.py::test_unique_index_backstop_maps_to_409_never_500`. The load test (#102) has not been run |

## Open items for the human reviewer

1. Deployment checks that need a running stack (#97, #98, #112): AUTHZ-2, AUTH-2, AUTH-3 (built bundle), API-4 (UAT), API-5 (load test, #102), HDR-1 to HDR-3 (browser), HDR-5 (ZAP), TLS-1, CFG-1, CFG-2, FILE-3 (`exiftool`), DATA-2 (#99, #100, #103), ARCH-1, ARCH-2 (#102).
2. Re-check now that the code is on `main`: VAL-4 (#233), AUTHZ-4 cancel (#224), FILE-4 delete and FILE-5 sweep (#244, #220), HDR-1 to HDR-4 (#245), API-5 cancel and override limits, DATA-1 for `GET /me/bookings` (#225).
3. Decide whether `Permissions-Policy: camera=(self)` (HDR-2) is wanted.
4. Sign the block at the top once the above are closed or accepted.

## Commands run

Run against a `postgres:16-alpine` container on a local port, roles created by `01-roles.sh`, migrations applied as the owner role to head (then `0019`, now `0021`, after #218 and #219 took `0018` and `0019`). `TEST_DATABASE_URL` pointed at an `au_sports_test` database on the same server; `TEST_APP_DATABASE_URL`/`TEST_OWNER_DATABASE_URL` at the production-like `au_sports` database.

```text
python -m uv run alembic upgrade head          # up to the REVOKE (now 0021) as the owner role
01-roles.sh re-run after GRANT UPDATE, DELETE ON audit_logs TO <app role>
                                               # app role: DELETE false, INSERT true, users DELETE true
python -m uv run pytest tests/unit tests/authz tests/concurrency \
  tests/integration/test_db_privileges.py tests/integration/test_migrations.py ... (see the PR description)
python -m uv run ruff check . ; ruff format --check . ; mypy
```

Results are in the PR description (counts and the known flaky tests).
