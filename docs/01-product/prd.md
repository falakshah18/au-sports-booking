# Product Requirements Document (PRD) — V1

## 1. Overview
The **AU Sports Booking System (V1)** replaces manual reception desk registers with an automated web platform built on **FastAPI**, **PostgreSQL**, and **React** (full stack in [ADR-001](../05-decisions/ADR-001-fastapi-react-stack.md)), hosted on Ahmedabad University's own VM.

## 2. Functional Requirements

### 2.1 Authentication & Verification
- **FR-01:** Users authenticate exclusively via Google sign-in (GCP OAuth client, no Firebase) using `@ahduni.edu.in` accounts. Non-AU email domains are rejected at login.
- **FR-02:** First-time student logins default to `PENDING` verification status. On `/onboarding` students select their **program** and **admission year**, upload **Front & Back photos of their physical AU ID card** (no phone or enrollment number input), and consent to the photos being stored. They can view live venue availability, but booking actions remain disabled until approved.
- **FR-03:** Admin/reception staff review pending registrations on the Admin Verification tab—inspecting each student's `@ahduni.edu.in` email, Google name, selected program & admission year, and **Front & Back ID card photos** (with click-to-zoom), with search by Name or Email and **Bulk Approve** checkboxes. Admins can correct the program/year before approving.
- **FR-04:** Verification **expires**. On approval the system sets `verified_until` to the earliest configured limit — periodic re-verification (`verification_validity_months`) and/or course end (`admission_year + program duration`, at `academic_year_end`) — or the admin enters it manually when no limit applies. No duration is hardcoded. Expired students (`EXPIRED`) cannot book until they re-upload their ID card for re-review or an admin extends `verified_until`. A reminder email is sent `expiry_reminder_days` (default 30) before expiry. After expiry, the daily sweep cancels confirmed bookings dated after `verified_until` as `CANCELLED_BY_ADMIN` with reason `VERIFICATION_EXPIRED`, restores quota, and sends no cancellation email on the expiry day.
- **FR-05:** Admins can revoke an individual student's access at any time (`REVOKED`). Revocation cancels the student's confirmed bookings with `end_time > now_ist` as `CANCELLED_BY_ADMIN`, restores quota, and queues access-revocation and booking-cancellation emails in the same transaction. Any released in-progress slot is re-offered only when at least `walk_in_cutoff_mins` remain.

### 2.2 Student Booking Experience
- **FR-06:** Students can view and book slots within the configured `advance_booking_days` window (default `0` = current calendar date in `Asia/Kolkata`) and configured `opening_time`–`closing_time` (default `08:00–20:00`), never beyond their `verified_until` date.
- **FR-07:** The booking interface displays a BookMyShow-style grid grouped by **Sport** and **Venue/Court**, color-coded as `Available` (Green), `Booked` (Red), `My Booking` (Blue), `Blocked` (Grey), `Quota Locked` (Amber), or `Past` (Muted). It refreshes automatically every 10–15 seconds (polling).
- **FR-08:** A live **Daily Quota Banner** at the top of the student dashboard displays used vs. remaining sport quotas for today.
- **FR-09:** Students can book up to the configured daily sport quota (default `1` booking of `60` mins per sport per day) across all courts of that sport. Booking different sports on the same day is permitted. One booking reserves the whole court.
- **FR-10:** Vacant slots remain bookable after their start time provided at least `walk_in_cutoff_mins` remain (default `15` minutes) before the slot ends. Leftover time at the end of the day is offered as a shorter final slot.
- **FR-11:** Bookings confirm immediately without admin approval or court check-in requirements.
- **FR-12 (Optional Student Self-Cancellation):** Controlled live via `enable_self_cancellation` in Admin Settings (default `true`; toggleable `false` anytime). When enabled, students can self-cancel a confirmed booking up to `self_cancel_cutoff_mins` (default `30` minutes; set `0` to allow anytime strictly before start time) before start time—or within a **3-minute grace window after `created_at`** (while `now_ist < end_time`) for accidental bookings—releasing the slot and restoring their daily quota.

### 2.3 Admin Operations & Slot Blocking
- **FR-13:** Admins can create, edit, or unblock slot blocks for **any future date, any time range, and any duration** in 15-minute increments. Recurring blocks are created by ticking weekdays and a date range (max `max_block_series_days`, default ~6 months) — e.g., WSP `08:00–09:30` & `16:00–17:30` and Sonia ma'am's university team training.
- **FR-14:** If an admin creates a block overlapping an existing `CONFIRMED` student booking, the system automatically cancels the student booking, restores their daily sport quota, and sends an automated email notification.
- **FR-15:** Admins can **optionally** manually book on behalf of an approved student for any future date (for desk walk-ups or special cases), cancel any booking, or **optionally** mark an unused booking as `NO_SHOW` (no mandatory attendance check; if still in progress, releases the slot immediately).
- **FR-16:** Admins can add, edit, or deactivate sports, courts/venues, and **academic programs** (name + course duration in years). Deactivating a sport or venue automatically cancels future `CONFIRMED` bookings (`end_time > now_ist`), restores daily quotas, and emails affected students.
- **FR-17:** The unified Admin Dashboard (`/admin`) highlights the **Pending Approvals count** prominently at the top, followed by date-range filtered analytics (monthly totals, breakdowns by court, hour, and day of week, peak & low-usage hours, court utilization %, active & new first-time users/month), paginated searchable history (with per-user summaries), **CSV & Excel (`.xlsx`)** exports, and a searchable DB-backed **Admin Audit Log**.
- **FR-18:** Admins can dynamically update all system rules (operating hours, slot duration, `quota_scope`, `max_courts_per_day`, daily quota, `block_granularity_mins`, `max_block_series_days`, walk-in cutoff, self-cancellation toggle & cutoff, advance booking days, verification validity, academic year end, expiry reminder days) via `/admin/settings`, and promote/demote admin roles and extend `verified_until` via `/admin/verifications` without code changes or restarts.

### 2.4 Notifications
- **FR-19:** Students receive emails (from the AU Google Workspace mailbox) only for: verification approved, access revoked, verification expiring soon, and booking cancelled by an admin or policy action (block preemption, manual override, sport/venue deactivation, revocation, ID-card deletion, or admin-shortened verification expiry). The automated expiry sweep sends no cancellation email on the expiry day. Emails are queued in the database and retried, so none are lost on a restart.

## 3. Non-Functional Requirements
- **NFR-01 (Concurrency):** Zero double-bookings under simultaneous requests via PostgreSQL row-level locking (`SELECT FOR UPDATE`) and a `btree_gist` exclusion constraint.
- **NFR-02 (Timezone Integrity):** All time validations execute strictly in `Asia/Kolkata` (IST).
- **NFR-03 (Performance):** Slot grid API responses under 200ms; booking mutations under 300ms.
- **NFR-04 (Responsiveness):** Fully usable on mobile browsers and desktop reception terminals.
- **NFR-05 (Cost):** Runs entirely on AU's own VM using free, open-source software and AU's existing Google Workspace — no paid cloud services, no Redis/Celery.
- **NFR-06 (Scalability):** Stateless API that scales by adding Uvicorn workers; a single modest VM (≈2 vCPU / 4 GB) should serve the whole university including the morning booking rush.
- **NFR-07 (Security):** AU-only sign-in, HttpOnly session cookie plus CSRF token, rate limiting, private ID card storage, and an immutable admin audit log.
