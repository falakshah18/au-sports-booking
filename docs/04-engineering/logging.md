# Audit & Application Logging
- **Application Logs:** Structured JSON logs in IST (`Asia/Kolkata`) written to stdout for Uvicorn/FastAPI requests and SMTP background task errors.
- **Database Audit Trail (`audit_logs`):** Every admin mutation (user approval/revocation, role change, block create/edit/delete, manual booking, booking reschedule/override, sport/venue CRUD, and `system_settings` updates) writes an immutable row to `audit_logs` (`actor_id`, `action_type`, `target_type`, `target_id`, `details`, `created_at`) viewable via `/admin/audit-logs`.
