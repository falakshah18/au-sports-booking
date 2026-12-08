# Core Business Rules Specification

## Rule 1: Operating Hours & Same-Day Window
- **Timezone:** `Asia/Kolkata` (IST).
- **Student Window:** Bookings are permitted **only** for `today` (`current_ist_date`) between `08:00` and `20:00`.
- **No Advance Booking:** Any student booking request where `booking_date != current_ist_date` is rejected (`400 Bad Request`).

## Rule 2: Daily Sport Quota (1 Hour Per Sport Per Day)
- A student may hold **at most 60 minutes (1 slot)** of `CONFIRMED` bookings **per sport per calendar day**, across **all** courts/venues belonging to that sport.
- **Forbidden:** Booking Badminton Court 1 (`16:00–17:00`) and Badminton Court 2 (`17:00–18:00`) or (`16:00–17:00`) on the same day.
- **Allowed:** Booking Badminton Court 1 (`16:00–17:00`) and Table Tennis Table 1 (`16:00–17:00` or `17:00–18:00`) on the same day.
- **Quota Refund Conditions:** A student's daily sport quota is restored if cancelled by an admin (including block preemption) or self-cancelled at least 30 minutes prior to `start_time`. Markings of `NO_SHOW` do NOT restore quota.

## Rule 3: Mid-Slot Walk-In Cutoff (15-Minute Minimum)
- If a slot's `start_time` has already passed, it remains bookable **if and only if** `end_time - current_ist_time >= 15 minutes`.
- **Example:** For `09:00–10:00`, booking at `09:30` (30 mins left) or `09:45` (15 mins left) succeeds; at `09:46` (14 mins left) it locks as `PAST`.

## Rule 4: Admin Slot Blocking & Automatic Preemption
- Admins can block any `venue_id` for any date range and time interval (`start_time`, `end_time`) in **30-minute increments** (e.g., WSP `08:00–09:30`, `16:00–17:30`).
- **Conflict Resolution:** Saving a block automatically transitions overlapping `CONFIRMED` bookings to `CANCELLED_BY_ADMIN`, frees those students' daily sport quotas, and sends an automated email notification.

## Rule 5: First-Time Eligibility Lifecycle
- New student accounts start with `verification_status = PENDING`.
- Admin approval sets `verification_status = APPROVED`. Verification happens **once, at first-time registration** — approval never expires and no annual re-approval or expiry job is required.
- Admins may still revoke access at any time (`verification_status = REVOKED`).

## Rule 6: Self-Cancellation Window (Optional Toggle)
- Controlled via `ENABLE_SELF_CANCELLATION=true`. Students can cancel their own `CONFIRMED` booking if `start_time - current_ist_time >= 30 minutes`.
