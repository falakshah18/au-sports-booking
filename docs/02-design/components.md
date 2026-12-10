# Core React Components

1. **`<QuotaBanner />`:** Displays used vs. remaining sport quotas based on active `system_settings` and per-sport overrides.
2. **`<SportSelector />`:** Accessible AU Crimson tab/pill selector for active sports.
3. **`<SlotGrid />` & `<SlotCell />`:** Dynamically renders slots from `opening_time` to `closing_time` in `slot_duration_mins` increments across courts with states (`AVAILABLE`, `BOOKED`, `MY_BOOKING`, `BLOCKED`, `QUOTA_LOCKED`, `PAST`) and partial sub-slots after admin blocks, driven strictly by server-authoritative IST time from `GET /slots` (never the device clock).
4. **`<BookingConfirmModal />`:** Confirms court, sport, date, and time window before `POST /api/v1/bookings`; on `409 SLOT_UNAVAILABLE`, automatically re-fetches `GET /slots` and shows a toast (*"Someone just grabbed that slot—schedule updated"*).
5. **`<BlockConflictModal />`:** Shows affected student bookings that will be auto-cancelled and refunded when saving an admin block.
6. **`<BulkApprovalTable />` & `<IdCardPreviewModal />`:** Searchable table with Front & Back ID card thumbnails, click-to-zoom modal, row checkboxes, `Approve Selected` / `Revoke` controls, and `Promote/Demote Admin` role actions.
7. **`<IdCardUploadForm />`:** Camera/file upload form on `/onboarding` for Front & Back AU ID card photos (`JPEG`/`PNG`/`WebP`, max `5 MB` each) with client-side `HEIC`-to-`JPEG` conversion and image compression/resizing in React so large phone camera photos (`6–12 MB`) upload reliably.
8. **`<SystemSettingsForm />`:** Admin form on `/admin/settings` to edit operating hours (any `HH:MM`), slot duration, `block_granularity_mins`, `quota_scope`, `max_courts_per_day`, daily quotas, cutoffs, advance days, and self-cancellation toggle live.
9. **`<AdminDashboardStats />`:** Top Pending Approvals alert card + utilization, day-of-week, peak/low-hour, and active/new user charts with CSV/Excel export.
