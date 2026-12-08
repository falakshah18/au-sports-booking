# Product Requirements Document (PRD) — V1

## 1. Overview
The **AU Sports Booking System (V1)** replaces manual reception desk registers with an automated web platform built on **FastAPI**, **PostgreSQL**, and **React**.

## 2. Functional Requirements

### 2.1 Authentication & Annual Gatekeeping
- **FR-01:** Users authenticate exclusively via Google OAuth using `@ahduni.edu.in` accounts. Non-AU email domains are rejected at login.
- **FR-02:** First-time student logins default to `PENDING` verification status. They can view live venue availability, but booking actions remain disabled until approved.
- **FR-03:** Admin/reception staff review pending registrations on the Admin Verification tab (with search by Name, Email, or Enrollment Number and **Bulk Approve** checkboxes).
- **FR-04:** Once approved, a student's eligibility remains valid until the configured academic year end date (`approved_until`), after which their status automatically transitions to `EXPIRED` and requires re-approval for the new academic year.
- **FR-05:** Admins can revoke an individual student's access at any time (`REVOKED`).

### 2.2 Student Booking Experience
- **FR-06:** Students can only view and book slots for the **current calendar date** (`Asia/Kolkata` timezone) between **08:00 and 20:00**.
- **FR-07:** The booking interface displays a BookMyShow-style grid grouped by **Sport** and **Venue/Court**, color-coded as `Available` (Green), `Booked` (Red), `Blocked` (Grey), or `Past` (Muted).
- **FR-08:** A live **Daily Quota Banner** at the top of the student dashboard displays used vs. remaining sport quotas for today.
- **FR-09:** Students can book **at most 1 hour per sport per day** across all courts of that sport. Booking two different sports on the same day is permitted.
- **FR-10:** Vacant slots remain bookable after their start time provided **at least 15 minutes remain** before the slot ends (e.g., a `09:00–10:00` slot remains bookable until `09:45`).
- **FR-11:** Bookings confirm immediately without admin approval or court check-in requirements.
- **FR-12:** *(Optional V1 Toggle)* Students can self-cancel a confirmed booking up to **30 minutes before start time**, immediately releasing the slot and restoring their 1-hour daily quota for that sport.

### 2.3 Admin Operations & Slot Blocking
- **FR-13:** Admins can create slot blocks for **any future date, any time range, and any duration** (supporting recurring schedules such as WSP `08:00–09:30` & `16:00–17:30` and Sonia ma'am's university team training).
- **FR-14:** If an admin creates a block overlapping an existing `CONFIRMED` student booking, the system automatically cancels the student booking, restores their daily 1-hour sport quota, and sends an automated email notification.
- **FR-15:** Admins can manually cancel any booking or mark an unused booking as `NO_SHOW` to release the slot immediately.
- **FR-16:** Admins can add, edit, or deactivate sports and courts/venues.
- **FR-17:** The Admin Analytics dashboard displays searchable historical booking logs, monthly booking totals, peak hours, and per-sport/per-court utilization.

## 3. Non-Functional Requirements
- **NFR-01 (Concurrency):** Zero double-bookings under simultaneous requests via PostgreSQL row-level locking (`SELECT FOR UPDATE`).
- **NFR-02 (Timezone Integrity):** All time validations execute strictly in `Asia/Kolkata` (IST).
- **NFR-03 (Performance):** Slot grid API responses under 200ms; booking mutations under 300ms.
- **NFR-04 (Responsiveness):** Fully usable on mobile browsers and desktop reception terminals.
