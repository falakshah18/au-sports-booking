# Pull request history

Every pull request in `falakshah18/au-sports-booking`, from #1 to #318. 180 pull requests exist (numbers are shared with issues, so there are gaps). The table was generated from the GitHub API on 20 Dec 2026. Counts: 173 merged, 6 closed without merging, 1 open.

How to read it:

- Date is the merge date (UTC), or the close date for closed pull requests.
- The summary is taken from the pull request title and description. Where the title was enough it is the title.
- Issues lists the issues the pull request closes or names in its title. For issue-by-issue detail see [issues.md](issues.md).
- Several pull requests were stacked on others. #248 and #249 were merged into another pull request's branch, so #258 and #257 re-sent them to main.

| PR | Date | State | What changed | Issues |
|---|---|---|---|---|
| #1 | 10 Dec 2026 | Merged | First decision log: V1 stack, verification expiry, open items. | - |
| #2 | 11 Dec 2026 | Merged | Self-cancel grace window runs to the slot end time; adds database constraints and error codes. | - |
| #110 | 11 Dec 2026 | Merged | Whole React front end built against a mock backend (MSW) from the v2 wireframes. | - |
| #111 | 11 Dec 2026 | Merged | v2 design docs: shared-capacity courts, three staff roles, brand assets and wireframes. | - |
| #113 | 11 Dec 2026 | Merged | Scaffold FastAPI project, uv setup, IST helpers, and Alembic skeleton. | #3 |
| #114 | 11 Dec 2026 | Merged | Add health and readiness endpoints. | #7 |
| #115 | 11 Dec 2026 | Merged | Add typed env configuration, .env.example, and CORS. | #10 |
| #116 | 11 Dec 2026 | Merged | Add error envelope, request IDs, and structured IST logging. | #6 |
| #117 | 11 Dec 2026 | Merged | Follow the cancellation, block-preview and closure rules from #2. | - |
| #121 | 11 Dec 2026 | Merged | Resolve M0 review follow-ups. | #120 |
| #122 | 12 Dec 2026 | Merged | Backend CI with ruff, mypy, pytest on PostgreSQL 16 and image build. | #5 |
| #123 | 12 Dec 2026 | Merged | Docker Compose stack with nginx, api, worker, db and mailpit. | #4 |
| #124 | 12 Dec 2026 | Merged | Pre-commit, CODEOWNERS, templates and branch-protection proposal. | #8 |
| #125 | 12 Dec 2026 | Merged | Least-privilege PostgreSQL roles and a one-shot migrate service. | #11 |
| #126 | 12 Dec 2026 | Merged | Alembic baseline, migration conventions and a migrated test database. | #12 |
| #127 | 12 Dec 2026 | Merged | Programs, sports and venues tables with court capacity. | #14 |
| #128 | 12 Dec 2026 | Merged | Users table with roles, verification expiry checks and rejection reason. | #13 |
| #129 | 12 Dec 2026 | Merged | ID card photo columns, consent and path-format checks, storage path rules. | #19 |
| #130 | 12 Dec 2026 | Merged | Add bookings table with spot numbers and partial unique indexes. | #15 |
| #131 | 12 Dec 2026 | Merged | Admin_blocks table with recurring series and overlap exclusion. | #16 |
| #132 | 12 Dec 2026 | Merged | System_settings singleton with documented defaults and get_settings. | #17 |
| #133 | 12 Dec 2026 | Merged | Add email_outbox and append-only audit_logs tables. | #18 |
| #134 | 12 Dec 2026 | Merged | Redraw ER, sequence and class diagrams from Mermaid sources. | #22 |
| #135 | 12 Dec 2026 | Merged | Session JWT and signed CSRF cookies, get_current_user and logout. | #25 |
| #136 | 12 Dec 2026 | Merged | Enforce CSRF token and Origin check on mutations. | #27 |
| #137 | 12 Dec 2026 | Merged | Role → permission map, require_permission/require_roles and role-matrix tests. | #28 |
| #138 | 12 Dec 2026 | Merged | GET /me with role, verification state, permissions and settings. | #26 |
| #139 | 12 Dec 2026 | Merged | Layering conventions, integrity-error mapping, model factories and concurrency test fixtures. | #21 |
| #140 | 12 Dec 2026 | Merged | Seed settings, placeholder courts and dev sample data. | #20 |
| #141 | 12 Dec 2026 | Merged | Verify Google ID tokens, restrict sign-in to @ahduni.edu.in and upsert the user. | #24 |
| #142 | 12 Dec 2026 | Merged | Map database errors globally to documented 409s and a generic 500. | #118 |
| #143 | 12 Dec 2026 | Merged | Audit log helper used by every staff mutation. | #32 |
| #144 | 12 Dec 2026 | Merged | Bootstrap Super admins from SUPER_ADMIN_EMAILS and sign in pre-created staff. | #29 |
| #156 | 12 Dec 2026 | Merged | GET /programs and shared programme/admission-year validation. | #34 |
| #157 | 12 Dec 2026 | Merged | Applies the team decisions of 12 Dec 2026 to the docs and ADRs (sender mailbox, 6-month deletion, 6-month renewal, who approves IDs, blocking, real courts). Docs only. | #46, #47, #48, #61, #72, #109 |
| #158 | 12 Dec 2026 | Merged | Verification status machine, student state in /me and verified-student guard. | #37 |
| #159 | 12 Dec 2026 | Merged | ID check queue and student detail API. | #38 |
| #160 | 12 Dec 2026 | Merged | POST /me/onboarding with ID photo validation and private storage. | #35 |
| #161 | 12 Dec 2026 | Merged | Staff-only ID photo serving with no caching. | #36 |
| #162 | 12 Dec 2026 | Merged | Approve an ID with computed verified_until. | #39 |
| #163 | 12 Dec 2026 | Merged | Reject an ID with a reason code and exact student message. | #40 |
| #164 | 12 Dec 2026 | Merged | Slot generator. | #49 |
| #165 | 12 Dec 2026 | Merged | GET /sports and GET /slots with capacity, spots_left and per-user state. | #50 |
| #166 | 12 Dec 2026 | Merged | Build the email outbox worker: SKIP LOCKED claiming, retries, throttling. | #74 |
| #167 | 12 Dec 2026 | Merged | Refuse --dev seed unless APP_ENV is set, and 400 for oversized onboarding ids. | - |
| #168 | 12 Dec 2026 | Merged | SMTP sender for the temporary Gmail mailbox and a test-email command. | #145 |
| #169 | 12 Dec 2026 | Merged | POST /bookings with row locks, capacity, spot_no, quotas and SLOT_FULL. | #51 |
| #170 | 12 Dec 2026 | Merged | Concurrency suite for POST /bookings. | #59 |
| #171 | 12 Dec 2026 | Merged | Wire onboarding to the real API with client-side HEIC conversion. | - |
| #172 | 12 Dec 2026 | Merged | Wire ID checks to the real API shapes. | #88 |
| #173 | 12 Dec 2026 | Merged | Point apiFetch at the real API. | #84 |
| #174 | 12 Dec 2026 | Merged | Grant BLOCK_COURTS to reception_admin. | #146 |
| #175 | 12 Dec 2026 | Merged | Give Reception admins Block courts tab, home card and route. | #147 |
| #176 | 12 Dec 2026 | Merged | Google sign-in on /login with ?next= return path. | #83 |
| #177 | 12 Dec 2026 | Merged | Wire student booking, My bookings and Profile to the real API. | #86 |
| #178 | 12 Dec 2026 | Merged | Staff & roles API — add, change role, remove, last Super admin guard. | #68 |
| #179 | 13 Dec 2026 | Merged | Unit, integration and attack tests for every feature on main, plus the bugs they found and six product decisions. | - |
| #180 | 12 Dec 2026 | Merged | ID checks use the documented GET /admin/users shape. | - |
| #181 | 12 Dec 2026 | Merged | /me sends rejection{}, ID-photo delete keeps REVOKED/EXPIRED. | - |
| #182 | 12 Dec 2026 | Closed, not merged | First nginx config attempt. Closed; the same work landed in #183. | #9 |
| #183 | 13 Dec 2026 | Merged | nginx config with SPA fallback, /api proxy, upload limits, gzip, smoke test and CI check. | #9 |
| #184 | 13 Dec 2026 | Merged | Dependency, secret and container-image scanning in CI. | #108 |
| #185 | 13 Dec 2026 | Merged | 6-month renewal end to end; drop programme length and academic-year end. | #148, #149 |
| #186 | 13 Dec 2026 | Merged | Enforce id_approver_roles on every ID check route. | #45 |
| #187 | 13 Dec 2026 | Merged | Staff roster for one court and slot. | #55 |
| #188 | 13 Dec 2026 | Merged | Activity log API with filters, search and plain-English summaries. | #71 |
| #189 | 12 Dec 2026 | Merged | GET /me re-issues a lost CSRF cookie; pass the Google client ID to the nginx build. | - |
| #191 | 13 Dec 2026 | Merged | Today board with courts × slots, counts, rosters and the Now marker. | #63 |
| #192 | 13 Dec 2026 | Closed, not merged | First backend attempt at the fixed 6-month renewal. Closed; the work landed in #185. | #148 |
| #193 | 13 Dec 2026 | Merged | Programmes CRUD for Super admins, names only. | #67 |
| #194 | 13 Dec 2026 | Merged | GET /admin/home with "Needs you now" cards and today's numbers, trimmed per role. | #62 |
| #195 | 13 Dec 2026 | Merged | Production seed without placeholder courts; every new court is a whole court. | #152 |
| #196 | 13 Dec 2026 | Merged | Booking rules API — read and update system_settings with validation, warnings and audit. | #69 |
| #197 | 13 Dec 2026 | Merged | Bulk approve endpoint, "Approve several at once". | #41 |
| #198 | 13 Dec 2026 | Merged | Invite text names the sport and the day, not just the time. | - |
| #199 | 13 Dec 2026 | Merged | Refuse invisible reject reasons and photo-less rejections; removing staff cancels their bookings. | - |
| #200 | 13 Dec 2026 | Merged | Dependabot dependency bump: Bump nginx/nginx-unprivileged from 1.30-alpine to 1.31-alpine in /deploy/nginx in the docker-minor-and-patch group across 1 directory. | - |
| #201 | 13 Dec 2026 | Merged | Dependabot dependency bump: Bump actions/upload-artifact from 4.6.2 to 7.0.2. | - |
| #202 | 13 Dec 2026 | Merged | Dependabot dependency bump: Bump docker/build-push-action from 6.19.2 to 7.4.0. | - |
| #203 | 13 Dec 2026 | Merged | Dependabot dependency bump: Bump pnpm/action-setup from 4 to 6. | - |
| #204 | 13 Dec 2026 | Merged | Dependabot dependency bump: Bump docker/setup-buildx-action from 3.12.0 to 4.4.1. | - |
| #205 | 13 Dec 2026 | Merged | Dependabot dependency bump: Bump actions/checkout from 4.4.0 to 7.0.1. | - |
| #206 | 13 Dec 2026 | Merged | Dependabot dependency bump: Bump actions/setup-node from 5 to 7. | - |
| #207 | 13 Dec 2026 | Merged | Dependabot dependency bump: Bump msw from 2.15.0 to 3.0.10 in /frontend. | - |
| #208 | 13 Dec 2026 | Merged | Dependabot dependency bump: Bump react-router from 7.18.7 to 8.5.4 in /frontend. | - |
| #209 | 13 Dec 2026 | Closed, not merged | Dependabot bump of @types/node. Closed without merging. | - |
| #210 | 13 Dec 2026 | Closed, not merged | Dependabot bump of TypeScript 6 to 7. Closed without merging. | - |
| #211 | 13 Dec 2026 | Merged | The Today board's ~150 KB target is for V1 whole courts. | #63 |
| #212 | 13 Dec 2026 | Merged | Staff bookings keep the walk-in cut-off; one-off end dates cap at 60 months; "within a few days". | - |
| #213 | 13 Dec 2026 | Merged | Require the graduation year at first verification. | #155 |
| #214 | 14 Dec 2026 | Merged | Delete a student's ID photos on request, Super admin only. | #44 |
| #215 | 14 Dec 2026 | Merged | Re-verification flow, expired_on and cancelled_after_expiry_count. | #43 |
| #216 | 14 Dec 2026 | Merged | Accept the terms again at every 6-month renewal. | #150 |
| #217 | 13 Dec 2026 | Merged | Daily job scheduler in the worker. | #78 |
| #218 | 14 Dec 2026 | Merged | Daily job deletes personal data 6 months after access ended. | #151 |
| #219 | 14 Dec 2026 | Merged | Correct programme/year, set or extend expiry and revoke approved students. | #42 |
| #220 | 14 Dec 2026 | Merged | Daily orphan ID card file sweep. | #119 |
| #221 | 14 Dec 2026 | Merged | Daily expiry-reminder job. | #80 |
| #222 | 14 Dec 2026 | Merged | Daily job to expire verifications and cancel later bookings. | #79 |
| #223 | 13 Dec 2026 | Merged | Access-expiring reminder and booking-cancelled-by-the-office emails. | #77 |
| #224 | 14 Dec 2026 | Merged | Self-cancel a spot with cutoff rule and 3-minute grace undo. | #52 |
| #225 | 14 Dec 2026 | Merged | GET /me/bookings and GET /me/quota/today. | #53 |
| #226 | 14 Dec 2026 | Merged | Show bookings left outside today's slots on the roster and Today board. | #190 |
| #227 | 14 Dec 2026 | Merged | Staff cancels one player's booking with a reason and emails the student. | #57 |
| #228 | 13 Dec 2026 | Merged | Block preemption service. | #58 |
| #229 | 14 Dec 2026 | Merged | Mark a player as no-show and undo it. | #56 |
| #230 | 14 Dec 2026 | Merged | Invite deep link helpers and canonical IST slot times. | #54 |
| #231 | 14 Dec 2026 | Merged | ID approved and ID rejected / access revoked emails. | #76 |
| #232 | 14 Dec 2026 | Merged | Blocks CRUD with weekly recurrence, single/series edit and delete. | #64 |
| #233 | 14 Dec 2026 | Merged | Booking history list with filters and CSV/Excel export. | #70 |
| #234 | 14 Dec 2026 | Merged | Make email and job failures visible to Super admins and ops. | #81 |
| #235 | 14 Dec 2026 | Merged | Block clash preview for create and edit. | #65 |
| #236 | 13 Dec 2026 | Merged | Courts and spots API with sports and courts CRUD. | #66 |
| #237 | 14 Dec 2026 | Merged | Dependabot dependency bump: Bump astral-sh/setup-uv from 6.8.0 to 10.4.2. | - |
| #238 | 14 Dec 2026 | Merged | Dependabot dependency bump: Bump the frontend-minor-and-patch group in /frontend with 2 updates. | - |
| #239 | 14 Dec 2026 | Closed, not merged | Dependabot bump of @types/node. Closed without merging. | - |
| #240 | 14 Dec 2026 | Merged | Write the Help & how-to guides for staff. | #94 |
| #241 | 15 Dec 2026 | Merged | Wire block courts, courts and spots, programmes, staff and booking rules to the real API. | #89 |
| #242 | 15 Dec 2026 | Merged | Wire staff Home and Today to the real API. | #87 |
| #243 | 15 Dec 2026 | Merged | Wire History & export and Activity log with email problems to the real API. | #90 |
| #244 | 14 Dec 2026 | Merged | Privacy notice, consent text, ID photo deletion procedure and orphan check. | #103 |
| #245 | 14 Dec 2026 | Merged | Security headers and CSP for the SPA and API. | #31 |
| #246 | 14 Dec 2026 | Merged | Rate limiting for sign-in, uploads, bookings and no-show actions. | #30 |
| #247 | 15 Dec 2026 | Merged | Neutral SMTP_FROM default and interim sender spam-test plan. | - |
| #248 | 14 Dec 2026 | Merged | k6 load test of the 8 AM rush. Stacked on #246, so it was merged into that branch, not main. Re-sent as #258. | #102 |
| #249 | 14 Dec 2026 | Merged | ASVS L2 security review and hardening. Stacked on #246, so it was merged into that branch, not main. Re-sent as #257. | #101 |
| #250 | 14 Dec 2026 | Merged | Performance budget check in CI and real-device test kit. | #93 |
| #251 | 14 Dec 2026 | Merged | WCAG 2.2 AA audit, axe scan of every route, and fixes. | #92 |
| #252 | 15 Dec 2026 | Merged | Playwright end-to-end tests for the three critical journeys. | #91 |
| #253 | 14 Dec 2026 | Merged | UAT plan, role scripts and findings template. | #104 |
| #254 | 15 Dec 2026 | Merged | Record the actor's role on every audit row. | #146 |
| #255 | 14 Dec 2026 | Merged | Undo_until keeps created_at's microseconds in the booking contract test. | - |
| #256 | 14 Dec 2026 | Merged | Health log leak check looks for ":5432", not bare digits. | - |
| #257 | 15 Dec 2026 | Merged | Brings the ASVS L2 security review and hardening from #249 onto main. | #101 |
| #258 | 15 Dec 2026 | Merged | Brings the k6 load test from #248 onto main. | #102 |
| #259 | 15 Dec 2026 | Merged | Record counts-only decision for co-players' names. | #60 |
| #260 | 15 Dec 2026 | Merged | AUTH_TEST_MODE developer sign-in and CI guard. | #83 |
| #261 | 15 Dec 2026 | Merged | Serve My bookings, cancel and quota from the real API. | #86 |
| #262 | 15 Dec 2026 | Merged | Finish wiring ID checks to the real API. | #88 |
| #263 | 15 Dec 2026 | Merged | Documents the refused 'undo no-show' error codes. The rest of the PR was superseded by #242. | #87 |
| #264 | 15 Dec 2026 | Merged | Wire staff setup screens to the real API and add Rules & regulations publishing. | #89 |
| #265 | 15 Dec 2026 | Merged | Preview every #77 variant and pin each wording with snapshots. | #77 |
| #266 | 15 Dec 2026 | Merged | GET /admin/analytics usage endpoint. | #73 |
| #267 | 15 Dec 2026 | Merged | Concurrency tests for overrides, closures, verification, blocks and a mixed soak. | #59 |
| #269 | 15 Dec 2026 | Merged | Run the axe scan after animations finish. | - |
| #270 | 15 Dec 2026 | Merged | Playwright axe scan of every role; Today cell names. | #92 |
| #271 | 16 Dec 2026 | Merged | Rules gate before Your details on first sign-in. | #86 |
| #272 | 16 Dec 2026 | Merged | Compute court utilisation in SQL. | #73 |
| #273 | 16 Dec 2026 | Merged | Waiting students only re-accept, a locked eligibility rule, refuse stale publishes. | #86, #89 |
| #274 | 16 Dec 2026 | Merged | Run the concurrency soak tests on main, nightly and on demand only. | #59 |
| #275 | 16 Dec 2026 | Merged | Open 08:00-21:00 by default; a new block starts on the next free hour. | #89 |
| #276 | 16 Dec 2026 | Merged | Emails arrive in Mailpit, exactly once. | #87, #88, #89, #90 |
| #277 | 16 Dec 2026 | Merged | 44 px targets, readable emails, direction controls stripped from names. | #92 |
| #285 | 16 Dec 2026 | Merged | Records the product decisions of 16 Dec 2026 in the open-items list. | - |
| #286 | 16 Dec 2026 | Merged | Fast subset on PRs, full suite nightly. | #59 |
| #287 | 16 Dec 2026 | Merged | Refuse comments in SMTP_FROM; several workers never pass the email limits. | #154 |
| #288 | 16 Dec 2026 | Merged | ID-check-date email wording matches its trigger table. | #77 |
| #289 | 16 Dec 2026 | Merged | Staff manual booking on behalf of a student. | #284 |
| #290 | 17 Dec 2026 | Merged | Sports office feedback of 14 Dec: one person books a whole court, two staff roles, no-show removed, simpler Today and ID check pages, terms on approval. | - |
| #291 | 18 Dec 2026 | Merged | Sports rules in the default rules text; alumni sentence dropped. | - |
| #292 | 18 Dec 2026 | Merged | Records the product decisions of 17 Dec 2026 in the open-items list. | - |
| #293 | 18 Dec 2026 | Merged | Privacy notice grievance contact from configuration. | #103 |
| #294 | 17 Dec 2026 | Closed, not merged | First wordmark attempt. Closed; the work landed in #299. | #107 |
| #295 | 17 Dec 2026 | Merged | Favicon, app icons and manifest built from the logo, all under src. | - |
| #298 | 17 Dec 2026 | Merged | Runs the app behind Firebase Hosting, Cloud Run and Cloud SQL: __session cookie, CSRF settings, body-size cap, deploy scripts. | #296 |
| #299 | 17 Dec 2026 | Merged | Text wordmark and neutral icon replace the AU logo. | #107 |
| #300 | 17 Dec 2026 | Merged | Announce route changes and add an error summary. | #278, #283 |
| #301 | 18 Dec 2026 | Merged | Rules before the ID upload every time, bulk reject removed, Super admin adds sports and courts. Reverses the 'after approval' part of ADR-014. | - |
| #302 | 18 Dec 2026 | Merged | Fixes the first Firebase and Cloud Run deploy (BuildKit image build, Windows path rewriting) and updates the launch checklist. | - |
| #303 | 18 Dec 2026 | Merged | Docs: records that V1 went live on Firebase on 18 Dec 2026, with the interim Super admin and sender. | #296, #297 |
| #304 | 18 Dec 2026 | Merged | Installable app with a service worker; new versions wait for the student to press Reload (ADR-015). | - |
| #305 | 19 Dec 2026 | Merged | Scale to zero: Cloud Scheduler calls the api every minute instead of an always-on worker (ADR-016). | - |
| #306 | 19 Dec 2026 | Merged | Real courts seed, quick reject reasons, approval never blocked by a rules change (open items 20 to 23). | - |
| #307 | 19 Dec 2026 | Merged | One shared 'Tennis / Pickleball' sport on Courts 1 and 2; desk renewal accepts any agreement on file (open item 33). | - |
| #308 | 19 Dec 2026 | Merged | Failed-send logs name the error class; Cloud SQL password policy flag. | - |
| #309 | 19 Dec 2026 | Merged | Staff with an AU account can book courts for themselves; personal Gmail sign-in only for listed Super admins (ADR-017). | - |
| #315 | 19 Dec 2026 | Merged | 'Staff' mark on staff bookings; personal sign-in domains become a deploy setting (open items 34 to 37). | - |
| #316 | 20 Dec 2026 | Merged | Gmail login uses AUTH LOGIN so a refused App password shows as an auth error. | #297 |
| #317 | - | Open | Open. AU Native look for the student panel (ADR-018). | - |
| #318 | 20 Dec 2026 | Merged | Stops Git Bash rewriting VITE_API_BASE_URL in the deploy; checks the built API base. | #296 |
