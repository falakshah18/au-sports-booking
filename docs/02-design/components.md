# Core React Components

1. **`<QuotaBanner />`:** Displays today's used vs. remaining sport quotas.
2. **`<SportSelector />`:** Accessible AU Crimson tab/pill selector for active sports.
3. **`<SlotGrid />` & `<SlotCell />`:** Renders `08:00–20:00` matrix across courts with states (`AVAILABLE`, `BOOKED`, `MY_BOOKING`, `BLOCKED`, `QUOTA_LOCKED`, `PAST`) and partial 30-min sub-slots after WSP blocks.
4. **`<BookingConfirmModal />`:** Confirms court, sport, date, and time window before `POST /api/v1/bookings`.
5. **`<BlockConflictModal />`:** Shows affected student bookings that will be auto-cancelled and refunded when saving an admin block.
6. **`<BulkApprovalTable />`:** Searchable table with row checkboxes and batch `Approve Selected` / `Revoke` controls.
