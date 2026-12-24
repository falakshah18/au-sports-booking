# Architecture Decision Records (ADRs)

| ID | Title | Status |
| :--- | :--- | :--- |
| [ADR-001](./ADR-001-fastapi-react-stack.md) | Adopt FastAPI + PostgreSQL + React Stack | Accepted (revised); hosting on an AU VM replaced by ADR-013 |
| [ADR-002](./ADR-002-first-time-manual-verification.md) | Manual ID Card Verification Without SIS Integration | Accepted, amended by ADR-003, ADR-006, ADR-011 & ADR-012 |
| [ADR-003](./ADR-003-verification-expiry.md) | Verification Expires (Configurable, Nothing Hardcoded) | Accepted, expiry logic replaced by ADR-012; programmes and admission year dropped by ADR-014 |
| [ADR-004](./ADR-004-google-oauth-gcp.md) | Google Sign-In via a Plain GCP OAuth Client (No Firebase Auth) | Accepted; hosting moved to Firebase by ADR-013; personal Gmail Super admins by ADR-017 |
| [ADR-005](./ADR-005-email-outbox.md) | PostgreSQL Email Outbox + Worker Instead of `BackgroundTasks` | Accepted, sender amended 2026-12-12 and by ADR-013; production sending by a scheduler tick (ADR-016) |
| [ADR-006](./ADR-006-id-card-storage.md) | Retain ID Card Photos as Server-Encoded WebP Files | Accepted, retention amended by ADR-011 |
| [ADR-007](./ADR-007-polling-tanstack-query.md) | Live Views Poll Every 10–15 s via TanStack Query | Accepted |
| [ADR-008](./ADR-008-shared-capacity-courts.md) | Shared-Capacity Courts (One Spot per Student per Slot) | Superseded by ADR-014 (whole-court bookings only) |
| [ADR-009](./ADR-009-staff-roles.md) | Three Fixed Staff Roles (Super admin, Reception admin, View only) | Superseded by ADR-014 (two roles: Super admin, Admin) |
| [ADR-010](./ADR-010-brand-assets-fonts-icons.md) | Text Wordmark (no AU Logo), Self-Hosted Stand-In Fonts and Lucide Icons | Accepted; logo decision superseded by ADR-020 (colours, fonts and icons stay) |
| [ADR-011](./ADR-011-data-retention.md) | Delete Personal Data 6 Months After a Student Stops Using the System | Accepted (amends ADR-006) |
| [ADR-012](./ADR-012-six-month-renewal.md) | Verification by 6-Month Renewal | Accepted (replaces ADR-003's expiry logic), amended by ADR-014 |
| [ADR-013](./ADR-013-firebase-hosting-cloud-run.md) | Deploy on Firebase Hosting + Cloud Run + Cloud SQL | Accepted, amended by ADR-016 (no always-on worker, `api` scales to zero) |
| [ADR-014](./ADR-014-sports-office-feedback-dec-2026.md) | Sports Office Feedback of 14 Dec 2026 (Whole Courts, Two Staff Roles, Terms and Conditions) | Accepted, amended 2026-12-18, 2026-12-19, by ADR-017 and by ADR-022 (wording and party size; supersedes ADR-008 and ADR-009) |
| [ADR-015](./ADR-015-installable-app-service-worker.md) | Installable App with a Service Worker (Updates Wait for the Student) | Accepted, install list amended by ADR-016 |
| [ADR-016](./ADR-016-scale-to-zero-scheduler-tick.md) | Scale to Zero (Cloud Scheduler Wake-ups Instead of an Always-on Worker) | Accepted (amends ADR-013, ADR-015) |
| [ADR-017](./ADR-017-staff-book-and-personal-super-admin.md) | Staff Book Courts for Themselves; Personal Gmail Only for Listed Super Admins | Accepted (amends ADR-004 and ADR-014) |
| [ADR-018](./ADR-018-au-native-student-panel.md) | AU Native Look for the Student Panel | Accepted (student pages; shared buttons and tabs), amended 2026-12-21/22 (sign-in, reading pages, student panel rebuild, staff panel, portrait ID cards) and by ADR-022 (Avl wording) |
| [ADR-019](./ADR-019-privacy-notice-in-app.md) | Super Admins Publish the Privacy Notice in the App; No Under-18 Handling | Accepted, amended 2026-12-22 (everyone agrees again when the notice changes) |
| [ADR-020](./ADR-020-official-logo-and-university-name.md) | Ahmedabad University's Official Logo, and Never "AU" in the Interface | Accepted (supersedes ADR-010's logo decision) |
| [ADR-021](./ADR-021-campus-geofence.md) | A Student May Book Only From Inside the Campus (Server-Checked Geofence) | Accepted (ships off until tested on a phone) |
| [ADR-022](./ADR-022-tentative-group-size-and-available-wording.md) | Ask for a Tentative Group Size, and Say "Available" Instead of "Free" | Accepted (issues #348, #349) |
