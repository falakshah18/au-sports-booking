# Ahmedabad University Sports Booking: handover guide

This is the front door for the team taking over the app. It points to the real documents and does not repeat them. Read it first, then follow the reading order below.

Facts here were checked against the repository and the GitHub issues and pull requests on 20 Dec 2026, and updated on 22 Dec 2026 for the AU Native release (`feat/au-native-final`) and on 23 Dec 2026 for the live tests, the install popup and the cost model (`feat/live-test-install-cost`). Where something could not be checked it says "unverified".

**Name.** The app is **Ahmedabad University Sports Booking** ("Sports Booking" under the home-screen icon). In anything students or staff read, the University is always "Ahmedabad University", never "AU", and the app shows the University's official logo (product owner, 22 Dec 2026, [ADR-020](../docs/05-decisions/ADR-020-official-logo-and-university-name.md)). "AU Native" and "AU Red" are only the names of the design system and its colour in the docs and code.

## What the app is

Ahmedabad University Sports Booking lets the University's students and staff book a sports court for the same day. A student signs in with their `@ahduni.edu.in` Google account, accepts the rules, sends photos of the front and back of their University ID card, and waits for the sports office to approve them. After that they pick a sport, a court and an hour, and book the whole court. They can share a picture invite with friends. Approval lasts 6 months, then they renew.

The sports office uses the same site to check IDs, see who is playing today, block courts for practice or repairs, cancel bookings with a reason, set the booking rules, publish the rules text and the privacy notice, and read the booking history and activity log. Staff checking a booked court on Today also see the booker's ID card. Emails go to students when they are approved, rejected, about to expire, or when staff cancel a booking. The app is live at https://sportsbooking-ahduni.web.app (since 18 Dec 2026).

## Who uses it

| Role | Who | What they can do |
|---|---|---|
| Student | Students, plus faculty and staff who play | Book a court, see and cancel their own bookings, send ID photos |
| Admin | Sports office staff | Check IDs, see Today, block courts, cancel bookings, manage other Admins, history, activity log. Can also book for themselves. |
| Super admin | Sports office manager and a deputy | Everything an Admin does, plus booking rules, rules and regulations, sports and courts, the privacy notice, and changing other Super admins |

The exact permission list is in [permissions.md](../docs/03-architecture/permissions.md). Terms used above are explained in [glossary.md](glossary.md).

## What runs where

All of production is in one Google Cloud and Firebase project, `sportsbooking-ahduni`, region `asia-south1` (Mumbai). Costs below are from the [cost model](../docs/07-operations/cost-model.md) (measured and priced on 22 Dec 2026 at Mumbai list prices): about ₹1,050 a month before GST (USD 11.36) in total, nearly all of it the database; use adds ₹10–80 a month.

| Piece | Technology | Where | Who pays |
|---|---|---|---|
| Web app (what people see) | React 19, TypeScript, Vite | Firebase Hosting | Free tier |
| API | Python 3.13, FastAPI | Cloud Run service `api`, scales to zero | Free tier at the University's size |
| Timer | Cloud Scheduler job `worker-tick`, every minute, sends due emails and runs daily jobs | Google Cloud | Free (3 jobs free) |
| Database changes | Cloud Run job `migrate` (Alembic migrations and seed) | Google Cloud | Free tier |
| Database | PostgreSQL 16, Cloud SQL instance `sports-db`, db-f1-micro | Google Cloud | About ₹1,000 a month (the floor) |
| ID card photos | Private Cloud Storage bucket `sportsbooking-ahduni-id-cards` | Google Cloud | Usage-based, small |
| Secrets | Secret Manager: `database-url`, `migration-database-url`, `jwt-secret`, `smtp-password` | Google Cloud | Usage-based, small |
| Sign-in | Google OAuth web client (no Firebase Auth), [ADR-004](../docs/05-decisions/ADR-004-google-oauth-gcp.md) | Same project | Free |
| Email | SMTP to `smtp.gmail.com` from an `@ahduni.edu.in` mailbox with an app password | The University's Google Workspace | Included in Workspace |
| Container images | Artifact Registry, last 2 kept | Google Cloud | About zero |
| Code and CI | GitHub repository `falakshah18/au-sports-booking`, GitHub Actions | GitHub | Free (public repository) |
| Local development and tests | Docker Compose with nginx, api, worker, db and Mailpit | Developer machines and CI | Free |

The Google Cloud bill is currently paid by the billing account linked to the project, which belongs to the project team. Moving the project and its billing to the University is a handover step (open item 1). On 19 Dec 2026 a Cloud Run spend cap of 100 rupees a month, created by Firebase, paused the live API. It was lifted for that month on 20 Dec ([#310](https://github.com/falakshah18/au-sports-booking/issues/310)) and could return at the start of a month. Raise or remove it in Billing, Budgets and caps before 1 Jan 2027 (open item 52).

## Start here: reading order

1. This page and the [glossary](glossary.md).
2. [Vision](../docs/01-product/vision.md) and [Scope](../docs/01-product/scope.md): what was built and what was left out on purpose.
3. [User flows](../docs/01-product/user-flows.md) and [Business rules](../docs/01-product/business-rules.md): how it behaves. Business rules is the source of truth for every number and limit.
4. [System architecture](../docs/03-architecture/system-architecture.md), then [Database](../docs/03-architecture/database.md) and [Booking engine](../docs/03-architecture/booking-engine.md).
5. [Open items](../docs/06-open-items.md) and the [launch checklist](../docs/LAUNCH_CHECKLIST.md): what is still undecided or undone. Read this before changing anything.
6. Running it: [runbook](runbook.md), [deploying to Firebase](../deploy/gcp/README.md) and [CI/CD](../docs/07-operations/ci-cd.md).
7. Changing it: [backend code reference](code-reference/backend.md), [frontend code reference](code-reference/frontend.md), [contributing](../CONTRIBUTING.md), [coding standards](../docs/04-engineering/coding-standards.md) and [testing strategy](../docs/04-engineering/testing-strategy.md).
8. Why it is built this way: the [decision records](../docs/05-decisions/README.md) (ADR-001 to ADR-020). The newest: [ADR-018](../docs/05-decisions/ADR-018-au-native-student-panel.md) (the AU Native look, amended 21–22 Dec 2026), [ADR-019](../docs/05-decisions/ADR-019-privacy-notice-in-app.md) (the privacy notice Super admins edit) and [ADR-020](../docs/05-decisions/ADR-020-official-logo-and-university-name.md) (the official logo and the name).
9. What happened and when: [pull request history](../docs/08-history/pull-requests.md) and [issue history](../docs/08-history/issues.md).

To run the app on your own machine, follow "Local development" in the [root README](../README.md).

## Open at handover

Taken from the open issues and [open items](../docs/06-open-items.md):

- Email delivery has not been confirmed. No email had been delivered by 20 Dec 2026; the launch checklist records Gmail refusing the stored app password. Fix the credential, move to a shared sports office mailbox and run the test email ([#297](https://github.com/falakshah18/au-sports-booking/issues/297)).
- The live site uses an interim developer account as Super admin. Add the real Super admins and remove it (open item 1).
- The privacy notice (now in the app, edited by Super admins on **Privacy notice**) and the terms (built-in version `2026-12-21`, from the Sports Handbook 2026-27) wait for approval by the Sports Office manager and the University's legal office; a Super admin then publishes the approved text ([#103](https://github.com/falakshah18/au-sports-booking/issues/103), open item 39). The under-18 question was withdrawn on 21 Dec 2026: every user is over 18.
- The Sports Office must agree to the photos of students the app shows (open item 41, [photo credits](../docs/02-design/au-native/README.md#photo-credits)).
- The AU Native release needs migrations 0026 and 0027, everyone agrees to the new terms once, and the GitHub variable `SMTP_FROM` must be renamed to "Ahmedabad University Sports Booking <…>" by hand ([LAUNCH_CHECKLIST.md](../docs/LAUNCH_CHECKLIST.md)).
- Since 22 Dec 2026 everyone agrees again whenever the terms or the privacy notice change (one tick on `/terms`, [ADR-019](../docs/05-decisions/ADR-019-privacy-notice-in-app.md), amended). Its deploy needs migration 0028, after which every student and staff member who books agrees once at their next visit; each later publication on Privacy notice or Rules & regulations asks everyone again ([LAUNCH_CHECKLIST.md](../docs/LAUNCH_CHECKLIST.md)).
- `pnpm brand:build` rebuilds the app icons from the official mark in `frontend/scripts/brand/ahmedabad-university-mark.png`; run it only after replacing that file ([brand README](../docs/02-design/assets/brand/README.md)).
- Search terms in request logs are now excluded from new Cloud Run request-log entries by `setup.sh` (`exclude-search-terms`, F-17, [#313](https://github.com/falakshah18/au-sports-booking/issues/313)); the exclusion has not yet been verified with a real search and does not cover organization or folder sinks. Whether the University reuses `@ahduni.edu.in` addresses is an accepted risk until its IT team confirms (F-18).
- Go-live work in [#296](https://github.com/falakshah18/au-sports-booking/issues/296): OAuth consent screen, custom domain, ownership move.
- Real-device tests of install, offline and updates were not recorded ([#314](https://github.com/falakshah18/au-sports-booking/issues/314), closed as a duplicate of #296; scenario S16 in [real-device-testing.md](../docs/07-operations/real-device-testing.md)). The read-only live suite (`frontend/e2e-live`) checks the signed-out pages in emulated browsers only ([testing-strategy.md](../docs/04-engineering/testing-strategy.md#live-cross-browser-suite-frontende2e-live-22-dec-2026)).
- Billing clean-up from the cost model is not applied yet: the Cloud Run spend cap, a budget alert of about ₹1,500, two disabled secret versions and the leftover Cloud Run job `worker` (open item 52).
- Owner decisions on behaviour changed after the live rater tests of 22–23 Dec 2026 (Undo toast 10 s, the A key's 5-second approve, `+` staff addresses, sport names need a letter, the reading font, the install popup for staff, and more): open items 42 to 51. Added in the review of #354: how long ID photos stay on the server and on the device, repeat cancels, the untouched first privacy notice, the install card wording and agreeing to the rules again at renewal (open items 53 to 58). Added in the security and QA review of 25 Dec 2026 (open items 59 to 76): the group size cap of 50, branch protection and required reviewers on `production`, who may skip the test gate, the Firebase web API key, server-side sign-out, Cloud Armor in front of Cloud Run, a public Terms page, one HSTS value, a `security.txt`, ID photo decoding residuals (the HEIC header that lies, the HEIC brand list, the unmeasured 5 s decode, request body buffering, uploads told to try again at a rush), deploy runs that fail on purpose, the gate's 100-run window, frontend packages in the signed-in deploy job and the firebaseapp.com address.

## Who to ask and what you now own

Fill in the blanks when you take over.

| Item | Owner at the University | Notes |
|---|---|---|
| Google Cloud project `sportsbooking-ahduni` (Owner role) | ________ | Billing account and who gets budget alerts: ________ |
| Billing account and spend caps | ________ | A budget alert was added on 20 Dec 2026 (#310). Check the Cloud Run cap. |
| GitHub repository and branch protection | ________ | Who can merge to `main`: ________ |
| Google OAuth client and consent screen | ________ | Publish status must be "In production" or only test users can sign in |
| Sending mailbox and its app password | ________ | Renew if the password is revoked |
| Super admins (sports office manager and deputy) | ________ | Set in `SUPER_ADMIN_EMAILS` and on Staff & roles |
| Privacy notice text (published by a Super admin on Privacy notice) | ________ | Contacts in it: sports@ahduni.edu.in, Help Desk 079 6191 1001. `PRIVACY_CONTACT_EMAIL` is still a required deploy setting but no longer shown (open item 40) |
| Rules and regulations text | ________ | Published by a Super admin |
| The University's legal contact for the privacy notice and the terms | ________ | Launch blocker until they approve (open item 39) |
| The University's IT contact (domain, DNS, mail) | ________ | For a custom domain and mail checks |
| On-call contact when the site is down | ________ | See the runbook |

## Every document in the repository

Paths are from the repository root. Files under `handover/` and `docs/08-history/` were added for this handover.

### Root and folders

| File | Purpose |
|---|---|
| [README.md](../README.md) | Project overview, key defaults, local development and sample data |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Branches, commits, pull requests and branch protection |
| [SECURITY.md](../SECURITY.md) | How to report a vulnerability privately |
| [backend/README.md](../backend/README.md) | Backend setup, commands, database roles |
| [frontend/README.md](../frontend/README.md) | Frontend setup, scripts and structure |
| [loadtest/README.md](../loadtest/README.md) | How to run the k6 load test of the 8 AM rush |
| [deploy/gcp/README.md](../deploy/gcp/README.md) | First-time setup and every release on Firebase and Cloud Run |
| [.github/pull_request_template.md](../.github/pull_request_template.md) | The checklist every pull request starts with |

### Handover

| File | Purpose |
|---|---|
| [handover/README.md](README.md) | This guide |
| [handover/glossary.md](glossary.md) | Every term used in the app and docs |
| [handover/runbook.md](runbook.md) | Day-to-day operation, incidents and rollback |
| [handover/code-reference/backend.md](code-reference/backend.md) | Module-by-module reference to the backend code |
| [handover/code-reference/frontend.md](code-reference/frontend.md) | Module-by-module reference to the frontend code |

### Product (docs/01-product)

| File | Purpose |
|---|---|
| [vision.md](../docs/01-product/vision.md) | The problem, the solution and who it is for |
| [prd.md](../docs/01-product/prd.md) | Numbered functional and non-functional requirements |
| [scope.md](../docs/01-product/scope.md) | What V1 includes and excludes |
| [personas.md](../docs/01-product/personas.md) | The people the app is built for |
| [user-flows.md](../docs/01-product/user-flows.md) | Step-by-step flows for students and staff |
| [business-rules.md](../docs/01-product/business-rules.md) | Every rule, number and limit, by rule |

### Design (docs/02-design)

| File | Purpose |
|---|---|
| [design-system.md](../docs/02-design/design-system.md) | Colours, type, spacing and accessibility rules |
| [pages.md](../docs/02-design/pages.md) | Every page and route |
| [components.md](../docs/02-design/components.md) | The shared React components |
| [wireframes.md](../docs/02-design/wireframes.md) | Wireframe inventory and the Penpot file |
| [assets/brand/README.md](../docs/02-design/assets/brand/README.md) | Brand assets: the official logo versions and the icons |
| [au-native/README.md](../docs/02-design/au-native/README.md), [au-native/SPEC.md](../docs/02-design/au-native/SPEC.md) | The AU Native design kit and build spec (§11: changes of 21–22 Dec 2026), and the photo credits |

### Architecture (docs/03-architecture)

| File | Purpose |
|---|---|
| [system-architecture.md](../docs/03-architecture/system-architecture.md) | The pieces and how they talk, with diagrams |
| [database.md](../docs/03-architecture/database.md) | Tables, constraints, indexes, retention |
| [booking-engine.md](../docs/03-architecture/booking-engine.md) | Slot maths, locking and how double booking is prevented |
| [auth.md](../docs/03-architecture/auth.md) | Google sign-in, session and CSRF cookies |
| [api-design.md](../docs/03-architecture/api-design.md) | Every API endpoint, request and response |
| [permissions.md](../docs/03-architecture/permissions.md) | Roles and the permission each endpoint needs |

### Engineering (docs/04-engineering)

| File | Purpose |
|---|---|
| [coding-standards.md](../docs/04-engineering/coding-standards.md) | Language, style and tooling rules |
| [testing-strategy.md](../docs/04-engineering/testing-strategy.md) | Test layers and how to run them |
| [error-handling.md](../docs/04-engineering/error-handling.md) | The error format and every error code |
| [logging.md](../docs/04-engineering/logging.md) | Application logs and the audit log |
| [security.md](../docs/04-engineering/security.md) | Security controls and environment variables |
| [accessibility-audit.md](../docs/04-engineering/accessibility-audit.md) | WCAG 2.2 AA audit: what failed and what was fixed |
| [interim-sender-spam-test.md](../docs/04-engineering/interim-sender-spam-test.md) | Plan for testing whether emails land in spam (not run yet) |

### Decisions (docs/05-decisions)

| File | Purpose |
|---|---|
| [README.md](../docs/05-decisions/README.md) | Index of ADR-001 to ADR-020 with status |
| ADR-001 to ADR-020 | One file per decision. The index lists each title and whether it was later changed. |
| [06-open-items.md](../docs/06-open-items.md) | Numbered decisions and questions, answered and pending |

### Operations (docs/07-operations and docs/LAUNCH_CHECKLIST.md)

| File | Purpose |
|---|---|
| [LAUNCH_CHECKLIST.md](../docs/LAUNCH_CHECKLIST.md) | What had to be true to launch and what is still open |
| [ci-cd.md](../docs/07-operations/ci-cd.md) | The GitHub Actions workflows and how deploys happen |
| [privacy-and-data.md](../docs/07-operations/privacy-and-data.md) | What is stored, who can see what, retention, the privacy notice and its editor, deleting a student's photos, breach steps |
| [security-review.md](../docs/07-operations/security-review.md) | OWASP ASVS Level 2 review with findings |
| [security-scanning.md](../docs/07-operations/security-scanning.md) | Dependency, secret and image scanning |
| [performance-budget.md](../docs/07-operations/performance-budget.md) | Size and speed limits enforced in CI, and the request, image and caching work of 22 Dec 2026 ("Performance and cost") |
| [cost-model.md](../docs/07-operations/cost-model.md) ([PDF](../docs/07-operations/cost-model.pdf)) | What the live app costs, fixed and variable, month by month for 2027, and the optimisations ranked |
| [load-test-report.md](../docs/07-operations/load-test-report.md) | Status of the 8 AM rush load test |
| [real-device-testing.md](../docs/07-operations/real-device-testing.md) | Phone and desktop test plan and recording sheet |
| [uat/README.md](../docs/07-operations/uat/README.md) | User acceptance test plan |
| [uat/scripts-student.md](../docs/07-operations/uat/scripts-student.md) | UAT steps for students |
| [uat/scripts-admin.md](../docs/07-operations/uat/scripts-admin.md) | UAT steps for Admins |
| [uat/scripts-super-admin.md](../docs/07-operations/uat/scripts-super-admin.md) | UAT steps for Super admins |
| [uat/findings.md](../docs/07-operations/uat/findings.md) | Log for recording UAT findings |

### History (docs/08-history)

| File | Purpose |
|---|---|
| [pull-requests.md](../docs/08-history/pull-requests.md) | Every pull request with date, summary and issues |
| [issues.md](../docs/08-history/issues.md) | Every issue, open and closed, with what delivered it |
