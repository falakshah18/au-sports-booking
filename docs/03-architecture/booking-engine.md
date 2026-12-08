# Booking Engine & Interval Math

## 1. 30-Minute Block Granularity vs. 1-Hour Slots
Operating hours (`08:00–20:00` IST) consist of twelve 1-hour windows (`[W_start, W_end)`).
- If an `admin_block` fully covers `[W_start, W_end)`, the slot renders `BLOCKED`.
- If a 30-minute block (e.g., WSP `08:00–09:30`) partially overlaps `09:00–10:00`, the remaining free sub-interval `[09:30, 10:00)` is exposed as `AVAILABLE` (while `10:00 - now_ist >= 15 mins`).

## 2. Atomic Booking Transaction (`POST /api/v1/bookings`)
1. Lock target `venues` row using `SELECT ... FOR UPDATE`.
2. Confirm `user.verification_status == 'APPROVED'` and `today_ist <= user.approved_until`.
3. Confirm `booking_date == today_ist`, within `08:00–20:00`, and `end_time - now_ist >= 15 minutes`.
4. Confirm zero existing `CONFIRMED` or `NO_SHOW` bookings for `(user.id, sport_id, today_ist)`.
5. Confirm zero overlapping `CONFIRMED` bookings or `admin_blocks` on `venue_id`.
6. Commit `CONFIRMED` booking.

## 3. Admin Block Preemption (`POST /api/v1/admin/blocks`)
1. Insert `admin_blocks` rows.
2. Transition overlapping `CONFIRMED` bookings to `CANCELLED_BY_ADMIN` (auto-restoring student daily sport quotas).
3. Send background email notifications to affected students.
