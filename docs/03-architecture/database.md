# Database Schema (PostgreSQL)

## Tables
1. **`users`:** `id (UUID PK)`, `email (UNIQUE)`, `full_name`, `enrollment_no (UNIQUE)`, `role ('student'|'admin')`, `verification_status ('PENDING'|'APPROVED'|'EXPIRED'|'REVOKED')`, `approved_until (DATE)`, `approved_by (FK)`, `created_at`
2. **`sports`:** `id (SERIAL PK)`, `name (UNIQUE)`, `is_active (BOOLEAN)`
3. **`venues`:** `id (SERIAL PK)`, `sport_id (FK)`, `name`, `is_active (BOOLEAN)`
4. **`bookings`:** `id (UUID PK)`, `user_id (FK)`, `venue_id (FK)`, `sport_id (FK)`, `booking_date (DATE)`, `start_time (TIMESTAMPTZ)`, `end_time (TIMESTAMPTZ)`, `status ('CONFIRMED'|'CANCELLED_BY_USER'|'CANCELLED_BY_ADMIN'|'NO_SHOW')`, `cancellation_reason`, `created_at`
5. **`admin_blocks`:** `id (UUID PK)`, `venue_id (FK)`, `block_date (DATE)`, `start_time (TIMESTAMPTZ)`, `end_time (TIMESTAMPTZ)`, `reason`, `created_by (FK)`, `created_at`

## Key Indexes
- `idx_bookings_user_date_sport` on `(user_id, booking_date, sport_id)` where `status IN ('CONFIRMED', 'NO_SHOW')`
- `idx_bookings_venue_date` on `(venue_id, booking_date, status)`
- `idx_blocks_venue_date` on `(venue_id, block_date)`
