# Product Requirements Document (PRD) — V1

## 1. Overview
The **AU Sports Booking System (V1)** replaces manual reception desk registers with an automated web platform built on **FastAPI**, **PostgreSQL**, and **React**.

## 2. Functional Requirements

### 2.1 Authentication & First-Time Gatekeeping
- **FR-01:** Users authenticate exclusively via Google OAuth using `@ahduni.edu.in` accounts. Non-AU email domains are rejected at login.
- **FR-02:** First-time student logins default to `PENDING` verification status and upload **Front & Back photos of their physical AU ID card** on `/onboarding` (no phone or enrollment number input). They can view live venue availability, but booking actions remain disabled until approved.
- **FR-03:** Admin/reception staff review pending registrations on the Admin Verification tab—inspecting each student's `@ahduni.edu.in` email, Google name, and **Front & Back ID card photos** (with click-to-zoom), with search by Name or Email and **Bulk Approve** checkboxes.
- **FR-04:** Verification is one-time only. Once approved, a student's eligibility remains valid indefinitely — there is no annual expiry, no `EXPIRED` status, and no re-approval required in subsequent academic years.
- **FR-05:** Admins can revoke an individual student's access at any time (`REVOKED`).

### 2.2 Student Booking Experience
- **FR-06:** Students can view and book slots within the configured `advance_booking_days` window (default `0` = current calendar date in `Asia/Kolkata`) and configured `opening_time`–`closing_time` (default `08:00–20:00`).
- **FR-07:** The booking interface displays a BookMyShow-style grid grouped by **Sport** and **Venue/Court**, color-coded as `Available` (Green), `Booked` (Red), `My Booking` (Blue), `Blocked` (Grey), `Quota Locked` (Amber), or `Past` (Muted).
- **FR-08:** A live **Daily Quota Banner** at the top of the student dashboard displays used vs. remaining sport quotas for today.
- **FR-09:** Students can book up to the configured daily sport quota (default `1` booking of `60` mins per sport per day) across all courts of that sport. Booking different sports on the same day is permitted.
- **FR-10:** Vacant slots remain bookable after their start time provided at least `walk_in_cutoff_mins` remain (default `15` minutes) before the slot ends.
- **FR-11:** Bookings confirm immediately without admin approval or court check-in requirements.
- **FR-12 (Optional Student Self-Cancellation):** Controlled live via `enable_self_cancellation` in Admin Settings (default `true`; toggleable `false` anytime). When enabled, students can self-cancel a confirmed booking up to `self_cancel_cutoff_mins` (default `30` minutes; set `0` to allow anytime) before start time—or within a **3-minute grace window after `created_at`** (while `now_ist < start_time`) for accidental bookings—releasing the slot and restoring their daily quota.

### 2.3 Admin Operations & Slot Blocking
- **FR-13:** Admins can create, edit, or unblock slot blocks for **any future date, any time range, and any duration** in 15-minute increments (supporting recurring schedules such as WSP `08:00–09:30` & `16:00–17:30` and Sonia ma'am's university team training).
- **FR-14:** If an admin creates a block overlapping an existing `CONFIRMED` student booking, the system automatically cancels the student booking, restores their daily sport quota, and sends an automated email notification.
- **FR-15:** Admins can **optionally** manually book on behalf of an approved student for any future date (for desk walk-ups or special cases), cancel any booking, or **optionally** mark an unused booking as `NO_SHOW` (no mandatory attendance check; if still in progress, releases the slot immediately).
- **FR-16:** Admins can add, edit, or deactivate sports and courts/venues.
- **FR-17:** The unified Admin Dashboard (`/admin`) highlights the **Pending Approvals count** prominently at the top, followed by date-range filtered analytics (monthly totals, breakdowns by court, hour, and day of week, peak & low-usage hours, court utilization %, active & new first-time users/month), paginated searchable history (with per-user summaries), **CSV & Excel (`.xlsx`)** exports, and a searchable DB-backed **Admin Audit Log**.

- **FR-18:** Admins can dynamically update all system rules (operating hours, slot duration, `quota_scope`, `max_courts_per_day`, daily quota, `block_granularity_mins`, walk-in cutoff, self-cancellation toggle & cutoff, advance booking days) via `/admin/settings`, and promote/demote admin roles via `/admin/verifications` without code changes or restarts.

## 3. Non-Functional Requirements
- **NFR-01 (Concurrency):** Zero double-bookings under simultaneous requests via PostgreSQL row-level locking (`SELECT FOR UPDATE`).
- **NFR-02 (Timezone Integrity):** All time validations execute strictly in `Asia/Kolkata` (IST).
- **NFR-03 (Performance):** Slot grid API responses under 200ms; booking mutations under 300ms.
- **NFR-04 (Responsiveness):** Fully usable on mobile browsers and desktop reception terminals.
