# Issue history

Every issue in `falakshah18/au-sports-booking`: 138 issues, 5 open and 133 closed. Generated from the GitHub API on 20 Dec 2026. See [pull-requests.md](pull-requests.md) for the pull requests.

How to read it:

- Pri is the P0 to P2 priority label (P0 highest, P2 lowest).
- 'Closed by' lists pull requests that GitHub links to the issue as closing it, or that say 'closes' in their text. 'Work in' means a pull request names the issue in its title or text without linking it. 'No linked PR' means the issue was closed by hand: usually an operations task, a decision, or work finished across several pull requests.
- Titles keep the wording of the issue, minus its priority and area tags. Issues about decisions start with 'Decide' or 'Decided'.

## Open issues (5)

| # | Pri | Title | What is still to do |
|---|---|---|---|
| #103 | P1 | Privacy notice, consent text and DPDP data handling / ID photo deletion procedure | Privacy notice and DPDP handling are built and documented. Still needed from outside the team: approval of the notice by the sports office manager and AU legal, AU legal's written answer on students under 18 (a launch blocker), and a rehearsal of the ID photo deletion procedure in UAT. |
| #268 | P2 | Redraw wireframes AD10 / AM01 (Reception Home) with the Block courts card | Redraw wireframes AD10 and AM01 (Reception Home) to show the Block courts card, then fix the AD10 row in the wireframes doc. Needs a designer. No code change. (Note: the wireframes doc is under docs/02-design.) |
| #296 | P0 | Deploy V1 to Firebase Hosting + Cloud Run + Cloud SQL and hand over | Tracking issue for the Firebase Hosting, Cloud Run and Cloud SQL deployment and handover. V1 is live; the issue stays open for go-live configuration (OAuth consent screen, custom domain, handover of project ownership) and the hardening steps listed in it. |
| #297 | P0 | Send automated emails from an @ahduni.edu.in mailbox (SMTP + app password) | Choose and configure an @ahduni.edu.in sending mailbox: create the App password, store it in Secret Manager, set the SMTP_* settings, then run the send-test-email job and check inbox versus spam. Email delivery had not worked since launch when the issue was last updated on 19 Dec 2026. |
| #313 | - | Decide F-17 (search terms in request logs) and F-18 (email vs Google sub) | Two owner decisions: F-17, whether to shorten log retention, filter or move staff search terms out of URLs; F-18, whether AU reuses @ahduni.edu.in addresses (if yes, key accounts on Google's sub as well as email). |

## Closed issues (133), by area

### platform (44)

| # | Pri | Title | Closed | Delivered by |
|---|---|---|---|---|
| #3 | P0 | Scaffold FastAPI backend: app factory, uv project, folder layout, IST time helpers | 11 Dec 2026 | Closed by #113 |
| #4 | P0 | Docker Compose stack: nginx, api, worker, db, mailpit with dev hot reload | 12 Dec 2026 | Closed by #123 |
| #5 | P0 | Backend CI: ruff, mypy, pytest against PostgreSQL 16, Docker image build | 12 Dec 2026 | Closed by #122 |
| #6 | P0 | Error envelope, request IDs and structured JSON logging (no PII) | 11 Dec 2026 | Closed by #116 |
| #7 | P0 | Health and readiness endpoints for Docker healthchecks | 11 Dec 2026 | Closed by #114 |
| #8 | P1 | Pre-commit hooks, CODEOWNERS, PR/issue templates and branch-protection proposal | 12 Dec 2026 | Closed by #124 |
| #9 | P1 | Nginx config: SPA fallback, /api proxy, upload size limits, gzip, cache headers | 13 Dec 2026 | Closed by #182, #183 |
| #10 | P0 | Environment variables and secrets: .env.example, typed validation, nothing secret in git | 11 Dec 2026 | Closed by #115 |
| #11 | P0 | Least-privilege PostgreSQL roles and a one-shot migrate service | 12 Dec 2026 | Closed by #125 |
| #12 | P0 | Alembic baseline, migration conventions and a migrated test database | 12 Dec 2026 | Closed by #126 |
| #17 | P0 | system_settings singleton with typed defaults (no_show_after_mins, id_approver_roles, 6-month verification period) | 12 Dec 2026 | Closed by #132 |
| #18 | P0 | email_outbox and append-only audit_logs tables | 12 Dec 2026 | Closed by #133 |
| #20 | P0 | Seed data: settings row, placeholder courts with capacities, dev programmes and dev users | 12 Dec 2026 | Closed by #140 |
| #21 | P0 | Repository/service conventions, model factories, API client and concurrency test fixtures | 12 Dec 2026 | Closed by #139 |
| #22 | P2 | Redraw the stale architecture diagrams (ER, sequence, class) from Mermaid sources | 12 Dec 2026 | Closed by #134 |
| #30 | P1 | Rate limiting for sign-in, uploads, bookings and no-show actions | 14 Dec 2026 | Closed by #246 |
| #31 | P1 | Security headers and Content-Security-Policy for the SPA and API | 14 Dec 2026 | Closed by #245 |
| #32 | P0 | Audit log helper used by every staff mutation | 12 Dec 2026 | Closed by #143 |
| #74 | P0 | Build the email outbox worker: SKIP LOCKED claiming, retries with backoff and a daily send limit | 12 Dec 2026 | Closed by #166 |
| #75 | P0 | Configure Google Workspace SMTP sending, with Mailpit in development | 12 Dec 2026 | No linked PR; Team decision of 12 Dec 2026, applied to the docs in #157 |
| #78 | P1 | Add the daily job scheduler to the worker (IST times, advisory locks, run log) | 13 Dec 2026 | Closed by #217 |
| #81 | P1 | Make email and job failures visible to ops and Super admins | 14 Dec 2026 | Closed by #234 |
| #82 | P1 | Decided: team-controlled sender mailbox for now (no AU sender account yet) | 12 Dec 2026 | No linked PR; Team decision of 12 Dec 2026, applied to the docs in #157 |
| #84 | P0 | Point apiFetch at the real API: CSRF cookie, session-expired handling, error-code copy, per-area mock switch | 12 Dec 2026 | Work in #137, #138, #173 (named, not linked) |
| #91 | P1 | Add Playwright end-to-end tests for the 3 critical journeys against Docker Compose | 17 Dec 2026 | Work in #252, #269 (named, not linked); Folded into #296 |
| #92 | P1 | Audit the app against WCAG 2.2 AA and fix what fails | 17 Dec 2026 | Work in #251, #252, #270, #277 (named, not linked); Folded into #296 |
| #93 | P1 | Test on real phones and desktops and enforce a performance budget | 17 Dec 2026 | Work in #250 (named, not linked); Folded into #296 |
| #95 | P2 | Fonts: keep the free stand-ins (Playfair Display, Source Sans 3) for V1; Zarah / Bliss 2 licences later | 17 Dec 2026 | No linked PR; Decision: keep the free stand-in fonts for V1 |
| #96 | P0 | Provision and harden the AU VM (deploy user, firewall, auto security updates, Docker, log rotation) | 12 Dec 2026 | No linked PR; Closed for now: hosting was deferred on 12 Dec 2026 (later replaced by #296) |
| #97 | P0 | Serve the app on its AU subdomain over HTTPS (certificate, TLS config, Google sign-in origin) | 12 Dec 2026 | No linked PR; Closed for now: hosting was deferred on 12 Dec 2026 (later replaced by #296) |
| #98 | P0 | Production compose override and deploy script with a migration step | 12 Dec 2026 | No linked PR; Team decision of 12 Dec 2026, applied to the docs in #157 |
| #99 | P1 | Back up PostgreSQL and ID photos (encrypted, off-VM) and run a restore drill | 12 Dec 2026 | No linked PR; Team decision of 12 Dec 2026, applied to the docs in #157 |
| #100 | P1 | Monitoring, uptime alerts and PII-free log retention | 12 Dec 2026 | No linked PR; Team decision of 12 Dec 2026, applied to the docs in #157 |
| #101 | P1 | Security review against OWASP ASVS L2 (checklist, fixes, sign-off) | 17 Dec 2026 | Work in #249, #257 (named, not linked); Folded into #296 |
| #104 | P1 | UAT with the sports office: scripts per role, feedback round and sign-off | 17 Dec 2026 | Work in #253 (named, not linked); Folded into #296 |
| #105 | P1 | Launch runbook, rollback plan and contacts | 12 Dec 2026 | No linked PR; Closed for now: hosting was deferred on 12 Dec 2026 (later replaced by #296) |
| #106 | P0 | Decide: AU VM details (access, OS, Docker allowed, subdomain, HTTPS provider)? | 12 Dec 2026 | No linked PR; Closed for now: hosting was deferred on 12 Dec 2026 (later replaced by #296) |
| #107 | P1 | Ask AU's branding office to approve the extracted AU logo (fallback: text wordmark) | 17 Dec 2026 | Closed by #294, #299 |
| #108 | P1 | Dependency, secret and container-image scanning in CI | 13 Dec 2026 | Closed by #184 |
| #118 | P1 | Map database errors globally: 23P01 / 23505 to documented 409s, never raw database errors | 12 Dec 2026 | Closed by #142 |
| #120 | P2 | Follow-ups from the M0 backend PR reviews (#114, #115, #116) | 11 Dec 2026 | Closed by #121 |
| #145 | P0 | Send automated emails from a temporary Gmail account (SMTP + app password) | 17 Dec 2026 | Work in #168 (named, not linked); Superseded by #297 |
| #152 | P1 | Remove placeholder courts from the production seed; treat every venue as whole court | 13 Dec 2026 | Closed by #195 |
| #154 | P1 | Interim Gmail sender: neutral SMTP_FROM default and test @ahduni.edu.in spam placement | 17 Dec 2026 | Work in #247, #287 (named, not linked); Superseded by #297 |

### onboarding (27)

| # | Pri | Title | Closed | Delivered by |
|---|---|---|---|---|
| #19 | P0 | ID card photo columns (paths, uploaded_at, consent) and private storage path rules | 12 Dec 2026 | Closed by #129 |
| #34 | P0 | GET /programs and shared validation for programme and admission year | 12 Dec 2026 | Closed by #156 |
| #35 | P0 | POST /me/onboarding: ID photo validation, HEIC handling, WebP re-encode, EXIF strip, private storage | 12 Dec 2026 | Closed by #160 |
| #36 | P0 | Staff-only ID photo serving (authorised stream, no caching) | 12 Dec 2026 | Closed by #161 |
| #37 | P0 | Verification status machine, student state in /me and verified-student guard | 12 Dec 2026 | Closed by #158 |
| #38 | P0 | ID check queue and student detail API (search, status filters, waiting time) | 12 Dec 2026 | Closed by #159 |
| #39 | P0 | Approve an ID with verified_until = today + renewal period, or a manual date | 12 Dec 2026 | Closed by #162 |
| #40 | P0 | Reject an ID with a reason code and the exact message the student sees | 12 Dec 2026 | Closed by #163 |
| #41 | P1 | Bulk approve endpoint ("Approve several at once") | 13 Dec 2026 | Closed by #197 |
| #42 | P1 | Correct programme/year, set or extend expiry, and revoke an approved student's access | 14 Dec 2026 | Closed by #219 |
| #43 | P1 | Re-verification flow for rejected and expired students | 14 Dec 2026 | Closed by #215 |
| #44 | P1 | Delete a student's ID photos on request (Super admin) | 14 Dec 2026 | Closed by #214 |
| #45 | P1 | Enforce the id_approver_roles setting on every ID check endpoint | 13 Dec 2026 | Closed by #186 |
| #46 | P1 | Decide: verification validity (months), academic year end and programme durations? | 12 Dec 2026 | Closed by #157 |
| #47 | P2 | Decide: can the admission year be read from the AU ID number? | 12 Dec 2026 | Closed by #157 |
| #48 | P1 | Decided: Reception admins and Super admins both approve new IDs and renewals | 12 Dec 2026 | Closed by #157 |
| #76 | P1 | Write the ID approved and ID rejected / access revoked emails | 14 Dec 2026 | Closed by #231 |
| #79 | P1 | Daily job: expire verifications and cancel bookings after verified_until | 14 Dec 2026 | Closed by #222 |
| #80 | P1 | Daily job: queue expiry reminders expiry_reminder_days before verified_until | 14 Dec 2026 | Closed by #221 |
| #85 | P0 | Wire the onboarding screens to the real API, with client-side HEIC conversion and compression | 12 Dec 2026 | Work in #171 (named, not linked) |
| #109 | P1 | Decided: delete ID photos and all personal data 6 months after a student stops using the app | 12 Dec 2026 | Closed by #157 |
| #119 | P1 | Daily job: delete orphaned ID card files (ID card orphan sweep) | 14 Dec 2026 | Closed by #220 |
| #148 | P1 | Replace programme-duration expiry with a fixed 6-month renewal (backend) | 13 Dec 2026 | Closed by #185, #192 |
| #149 | P1 | Remove programme-duration and academic-year-end UI; show the 6-month renewal (frontend) | 13 Dec 2026 | Closed by #185 |
| #150 | P1 | Terms and conditions re-acceptance at every 6-month renewal | 14 Dec 2026 | Closed by #216 |
| #151 | P1 | Daily job: delete personal data 6 months after a student's access ended | 14 Dec 2026 | Closed by #218 |
| #155 | P2 | Registration form: required graduation year (informational only) | 13 Dec 2026 | Closed by #213 |

### staff (21)

| # | Pri | Title | Closed | Delivered by |
|---|---|---|---|---|
| #16 | P0 | admin_blocks table with recurring series (recurrence_group_id) | 12 Dec 2026 | Closed by #131 |
| #62 | P1 | GET /admin/home: "Needs you now" cards and today's numbers, trimmed per role | 13 Dec 2026 | Closed by #194 |
| #63 | P1 | GET /admin/bookings/today: Today board (courts × slots, counts, rosters, Now marker) | 13 Dec 2026 | Closed by #191 |
| #64 | P1 | Blocks CRUD with weekly recurrence (max_block_series_days), single/series edit and delete | 14 Dec 2026 | Closed by #232 |
| #65 | P1 | Block clash preview: affected bookings and students before saving (create and edit) | 14 Dec 2026 | Closed by #235 |
| #66 | P1 | Courts & spots API: sports and courts CRUD, capacity (whole court / shared spots), open/closed | 13 Dec 2026 | Closed by #236 |
| #67 | P1 | Programmes CRUD (name, active) | 13 Dec 2026 | Closed by #193 |
| #68 | P1 | Staff & roles API: add by email, change role, remove, last-Super-admin protection | 12 Dec 2026 | Closed by #178 |
| #69 | P1 | Booking rules API: read/update system_settings with validation and warnings | 13 Dec 2026 | Closed by #196 |
| #70 | P1 | Booking history list with filters and CSV/Excel export | 14 Dec 2026 | Closed by #233 |
| #71 | P1 | Activity log API (Super admin only): filters, search and plain-English summaries | 13 Dec 2026 | Closed by #188 |
| #72 | P2 | Decided: Reception admins and Super admins can both block courts whenever needed | 12 Dec 2026 | Closed by #157 |
| #73 | P2 | Usage analytics endpoint for History & export (monthly totals, utilisation with capacity) | 16 Dec 2026 | Work in #266, #272 (named, not linked) |
| #87 | P1 | Wire staff Home and Today to the real API (roster, no-show and undo, cancel a player) | 15 Dec 2026 | Closed by #242 |
| #88 | P0 | Wire ID checks to the real API (queue, photos, approve, reject reasons, bulk approve, corrections) | 17 Dec 2026 | Work in #172, #262, #276 (named, not linked); Folded into #296 |
| #89 | P1 | Wire Block courts, Courts & spots, Programmes, Staff & roles and Booking rules to the real API | 17 Dec 2026 | Work in #241, #264, #273, #275, #276, #306, #307 (named, not linked); Folded into #296 |
| #90 | P1 | Wire History & export, analytics and Activity log (incl. email problems) to the real API | 17 Dec 2026 | Work in #188, #243, #276 (named, not linked); Folded into #296 |
| #94 | P1 | Write the Help & how-to content for staff (2-minute guides) | 14 Dec 2026 | Closed by #240 |
| #146 | P1 | Let Reception admins block courts: add BLOCK_COURTS to reception_admin (backend map + tests) | 15 Dec 2026 | Closed by #174 |
| #147 | P1 | Show Block courts to Reception admins: nav tab, Home card, routes and can() map | 15 Dec 2026 | Work in #175 (named, not linked); Code done in #174 and #175; wireframe redraw split to #268 |
| #284 | P1 | Staff manual-booking endpoint | 16 Dec 2026 | Closed by #289 |

### booking (20)

| # | Pri | Title | Closed | Delivered by |
|---|---|---|---|---|
| #14 | P0 | programs, sports and venues tables (court capacity, is_active) | 12 Dec 2026 | Closed by #127 |
| #15 | P0 | bookings table: spot_no, statuses incl. NO_SHOW, two partial unique indexes | 12 Dec 2026 | Closed by #130 |
| #49 | P0 | Build the slot generator: hours, slot length, short last slot, blocks, walk-in cutoff (IST) | 12 Dec 2026 | Closed by #164 |
| #50 | P0 | GET /slots and GET /sports: capacity, spots_left and per-user slot state (counts only) | 12 Dec 2026 | Closed by #165 |
| #51 | P0 | POST /bookings: users → sports → venues row locks, capacity, spot_no, quotas and 409 SLOT_FULL | 12 Dec 2026 | Closed by #169 |
| #52 | P1 | Self-cancel a spot: cutoff rule and 3-minute grace undo | 14 Dec 2026 | Closed by #224 |
| #53 | P1 | GET /me/bookings (Upcoming / Past) and GET /me/quota/today | 14 Dec 2026 | Closed by #225 |
| #54 | P1 | Invite-friends deep link: canonical slot times, param validation and safe return after sign-in | 14 Dec 2026 | Closed by #230 |
| #55 | P1 | Staff roster for one court and slot (GET /admin/bookings/roster) | 13 Dec 2026 | Closed by #187 |
| #56 | P1 | Mark a player as no-show and undo it (timing rules, frees the spot) | 14 Dec 2026 | Closed by #229 |
| #57 | P1 | Staff cancels one player's booking with a reason and emails the student | 14 Dec 2026 | Closed by #227 |
| #58 | P1 | Block preemption service: cancel every spot in overlapping slots and queue one email per student | 13 Dec 2026 | Closed by #228 |
| #59 | P0 | Concurrency test suite: last-spot race, one spot per student, quota, undo and block races | 16 Dec 2026 | Closed by #286 |
| #60 | P1 | Decided: students see counts only, never co-players' names (V1) | 15 Dec 2026 | Closed by #259 |
| #61 | P1 | Decided: Suryaraj enters the real sports and courts; editable later via Add sport / Add court | 12 Dec 2026 | Closed by #157 |
| #77 | P1 | Write the access-expiring reminder and booking-cancelled-by-the-office emails | 17 Dec 2026 | Work in #223, #265, #288, #301 (named, not linked); Owner approved the email wording on 17 Dec 2026 |
| #86 | P0 | Wire student booking, My bookings and Profile to the real API (polling, SLOT_FULL, invite link, cancel/undo) | 17 Dec 2026 | Closed by #261 |
| #102 | P1 | Load test the 8 AM booking rush (k6: p95 < 500 ms, zero over-bookings) | 17 Dec 2026 | Work in #248, #258 (named, not linked); Folded into #296 |
| #153 | P2 | Shared-capacity schema (venues.capacity, spot_no): kept unused in V1, revisit after launch | 17 Dec 2026 | Work in #195, #290 (named, not linked); Folded into #296 |
| #190 | P1 | Roster and Today board: show bookings left outside today's slots after an hours change | 14 Dec 2026 | Closed by #226 |

### auth (10)

| # | Pri | Title | Closed | Delivered by |
|---|---|---|---|---|
| #13 | P0 | users table: 4 roles, verification fields, staff-exempt expiry CHECK, rejection reason | 12 Dec 2026 | Closed by #128 |
| #23 | P0 | Set up the Google OAuth client (team's External client for V1, AU Internal later) and document it | 12 Dec 2026 | No linked PR; Closed for now: GCP setup deferred; the OAuth client was later made for #296 |
| #24 | P0 | Verify Google ID tokens, restrict sign-in to @ahduni.edu.in and upsert the user | 12 Dec 2026 | Closed by #141 |
| #25 | P0 | Session and CSRF cookies: issue, rotate, expire, log out | 12 Dec 2026 | Closed by #135 |
| #26 | P0 | GET /me with role, verification state, effective permissions and settings | 12 Dec 2026 | Closed by #138 |
| #27 | P0 | Enforce CSRF double-submit token and Origin check on mutations | 12 Dec 2026 | Closed by #136 |
| #28 | P0 | RBAC permission dependencies for the four roles, role-matrix tests and frontend parity | 12 Dec 2026 | Closed by #137 |
| #29 | P0 | Bootstrap Super admins from SUPER_ADMIN_EMAILS and sign in pre-created staff | 12 Dec 2026 | Closed by #144 |
| #33 | P0 | Bootstrap Super admins: sports office manager + one deputy (emails pending) | 17 Dec 2026 | Work in #292 (named, not linked); Folded into #296 |
| #83 | P0 | Wire Google sign-in (@react-oauth/google) and the /me session to the real API | 17 Dec 2026 | Work in #141, #176, #260 (named, not linked); Folded into #296 |

### accessibility (6)

| # | Pri | Title | Closed | Delivered by |
|---|---|---|---|---|
| #278 | P1 | No error summary component for multi-field forms | 17 Dec 2026 | Closed by #300 |
| #279 | P1 | History table student-name buttons were 24 px high | 17 Dec 2026 | No linked PR; Closed: finding recorded as fixed in the accessibility audit |
| #280 | P1 | Logo link was 125x41 px (fixed) | 17 Dec 2026 | No linked PR; Closed: finding recorded as fixed in the accessibility audit |
| #281 | P1 | Emails (#76, #77): checked and fixed | 17 Dec 2026 | No linked PR; Closed: finding recorded as fixed in the accessibility audit |
| #282 | P1 | Names with direction-override characters (fixed) | 17 Dec 2026 | No linked PR; Closed: finding recorded as fixed in the accessibility audit |
| #283 | P1 | Route changes are not announced | 17 Dec 2026 | Closed by #300 |

### general (5)

| # | Pri | Title | Closed | Delivered by |
|---|---|---|---|---|
| #112 | - | Roadmap: V1 milestones and how to pick up work | 17 Dec 2026 | No linked PR; Folded into #296 |
| #310 | - | Live API down since 19 Dec 14:30 IST: billing disabled (payment mandate cap) | 20 Dec 2026 | No linked PR; Resolved 20 Dec 2026: a Cloud Run spend cap of 100 rupees a month paused the service; it was lifted and a budget alert added |
| #311 | - | No email delivered since launch: test send and fix | 19 Dec 2026 | No linked PR; Duplicate of #297 |
| #312 | - | After billing returns: deploy main, setup.sh hardening, IAM, monitoring | 19 Dec 2026 | No linked PR; Duplicate of #296 |
| #314 | - | Real-device test of install, offline and update (S16) | 19 Dec 2026 | No linked PR; Duplicate of #296 |
