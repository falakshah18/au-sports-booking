# Architecture Decision Records (ADRs)

| ID | Title | Status |
| :--- | :--- | :--- |
| [ADR-001](./ADR-001-fastapi-react-stack.md) | Adopt FastAPI + PostgreSQL + React Stack | Accepted (revised) |
| [ADR-002](./ADR-002-first-time-manual-verification.md) | Manual ID Card Verification Without SIS Integration | Accepted, amended by ADR-003, ADR-006, ADR-011 & ADR-012 |
| [ADR-003](./ADR-003-verification-expiry.md) | Verification Expires (Configurable, Nothing Hardcoded) | Accepted, expiry logic replaced by ADR-012 |
| [ADR-004](./ADR-004-google-oauth-gcp.md) | Google Sign-In via a Plain GCP OAuth Client (No Firebase Auth) | Accepted; hosting moved to Firebase by ADR-013 |
| [ADR-005](./ADR-005-email-outbox.md) | PostgreSQL Email Outbox + Worker Instead of `BackgroundTasks` | Accepted, sender amended 2026-12-12 |
| [ADR-006](./ADR-006-id-card-storage.md) | Retain ID Card Photos as Server-Encoded WebP Files | Accepted, retention amended by ADR-011 |
| [ADR-007](./ADR-007-polling-tanstack-query.md) | Live Views Poll Every 10–15 s via TanStack Query | Accepted |
| [ADR-008](./ADR-008-shared-capacity-courts.md) | Shared-Capacity Courts (One Spot per Student per Slot) | Accepted; every venue uses capacity 1 for now |
| [ADR-009](./ADR-009-staff-roles.md) | Three Fixed Staff Roles (Super admin, Reception admin, View only) | Accepted, amended 2026-12-12 (Reception admins may block courts) |
| [ADR-010](./ADR-010-brand-assets-fonts-icons.md) | Text Wordmark (no AU Logo), Self-Hosted Stand-In Fonts and Lucide Icons | Accepted |
| [ADR-011](./ADR-011-data-retention.md) | Delete Personal Data 6 Months After a Student Stops Using the System | Accepted (amends ADR-006) |
| [ADR-012](./ADR-012-six-month-renewal.md) | Verification by 6-Month Renewal | Accepted (replaces ADR-003's expiry logic) |
| [ADR-013](./ADR-013-firebase-hosting-cloud-run.md) | Deploy on Firebase Hosting + Cloud Run + Cloud SQL | Accepted |
