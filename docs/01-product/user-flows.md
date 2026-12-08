# User Flows

## Flow 1: First-Time Student Registration & Approval
1. Student signs in with their `@ahduni.edu.in` Google account.
2. FastAPI creates a `User` record (`status = PENDING`) and prompts for **Full Name** and **Enrollment Number**.
3. Student views live slot availability while booking remains disabled until first-time verification.
4. Reception opens **Admin -> Student Verification**, selects pending students via checkboxes, and clicks **Bulk Approve**.
5. Student status becomes `APPROVED`; booking unlocks immediately and stays unlocked permanently (no re-approval in later years).

## Flow 2: Same-Day Student Booking
1. Approved student opens `/book` (`08:00–20:00` IST) and sees the top **Daily Quota Banner**.
2. Student picks a sport, taps a green slot, and confirms in the modal.
3. FastAPI acquires a PostgreSQL row lock (`SELECT FOR UPDATE`), validates all rules, and confirms the booking in under 300ms.

## Flow 3: Admin WSP / Team Training Block with Preemption
1. Admin opens **Admin -> Slot Blocking**, selects courts, dates, and `16:00–17:30` for WSP / Sonia ma'am's training.
2. System previews any overlapping student bookings.
3. Admin confirms; overlapping bookings are auto-cancelled, student quotas are restored, and email alerts are dispatched.
