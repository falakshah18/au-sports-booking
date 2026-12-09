# Database Schema (PostgreSQL 16 + Alembic Migrations)

## Tables
1. **`system_settings`:** Singleton config row (`id INTEGER PK CHECK (id = 1)`), `opening_time (TIME, default '08:00')`, `closing_time (TIME, default '20:00')`, `slot_duration_mins (INT, default 60)`, `block_granularity_mins (INT, default 15)`, `quota_scope ('per_sport'|'per_court', default 'per_sport')`, `default_daily_quota (INT, default 1)`, `max_courts_per_day (INT NULLABLE, default NULL)`, `walk_in_cutoff_mins (INT, default 15)`, `enable_self_cancellation (BOOLEAN, default true)`, `self_cancel_cutoff_mins (INT, default 30)`, `advance_booking_days (INT, default 0)`, `updated_by (UUID NULLABLE, FK -> users.id)`, `updated_at (TIMESTAMPTZ)`
2. **`users`:** `id (UUID PK)`, `email (UNIQUE)`, `full_name` (from Google OAuth), `id_card_front_path (TEXT NULLABLE — required for students)`, `id_card_back_path (TEXT NULLABLE — required for students)`, `role ('student'|'admin')`, `verification_status ('PENDING'|'APPROVED'|'REVOKED')`, `approved_by (FK)`, `created_at`
3. **`sports`:** `id (SERIAL PK)`, `name (UNIQUE)`, `daily_quota_override (INT NULLABLE)`, `slot_duration_override (INT NULLABLE)`, `is_active (BOOLEAN)`
4. **`venues`:** `id (SERIAL PK)`, `sport_id (FK)`, `name`, `is_active (BOOLEAN)`
5. **`bookings`:** `id (UUID PK)`, `user_id (FK)`, `venue_id (FK)`, `sport_id (FK)`, `booking_date (DATE)`, `start_time (TIMESTAMPTZ)`, `end_time (TIMESTAMPTZ)`, `status ('CONFIRMED'|'CANCELLED_BY_USER'|'CANCELLED_BY_ADMIN'|'NO_SHOW')`, `cancellation_reason`, `created_at`
6. **`admin_blocks`:** `id (UUID PK)`, `venue_id (FK)`, `recurrence_group_id (UUID NULLABLE)`, `block_date (DATE)`, `start_time (TIMESTAMPTZ)`, `end_time (TIMESTAMPTZ)`, `reason`, `created_by (FK)`, `created_at`
7. **`audit_logs`:** `id (UUID PK)`, `actor_id (FK -> users.id)`, `action_type (VARCHAR)`, `target_type (VARCHAR)`, `target_id (VARCHAR)`, `details (JSONB)`, `created_at (TIMESTAMPTZ)`

## Constraints & Indexes
- **DB-Level Double-Booking Prevention (`btree_gist`):** `EXCLUDE USING gist (venue_id WITH =, tstzrange(start_time, end_time) WITH &&) WHERE (status = 'CONFIRMED')` on `bookings`
- `idx_bookings_user_date_sport` on `(user_id, booking_date, sport_id)` where `status IN ('CONFIRMED', 'NO_SHOW')`
- `idx_bookings_venue_date` on `(venue_id, booking_date, status)`
- `idx_blocks_venue_date` on `(venue_id, block_date)`
- `idx_blocks_recurrence_group` on `(recurrence_group_id)` where `recurrence_group_id IS NOT NULL`
- `idx_audit_logs_created` on `(created_at DESC)` and `(actor_id, action_type)`
