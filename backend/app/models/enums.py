"""String enums shared by models, schemas and ``app/auth/permissions.py``.

Each is stored as ``VARCHAR`` plus a named ``CHECK`` listing the same values (no native PostgreSQL
``ENUM``). Values must equal the ``CHECK`` lists in the migrations and the unions in
``frontend/src/lib/api/types.ts``; parity tests enforce both. Map a column with
``app.db.base.enum_column()``.
"""

from enum import StrEnum


class Role(StrEnum):
    """``users.role``: one student role and two fixed staff roles (ADR-009).

    Since migration 0025 (sports office, 14 Dec 2026) an Admin can do everything a Super admin can
    except the Booking rules page; ``reception_admin`` became ``admin`` and ``view_only`` was
    retired. Old audit rows may still name the retired values.
    """

    STUDENT = "student"
    SUPER_ADMIN = "super_admin"
    ADMIN = "admin"


STAFF_ROLES: frozenset[Role] = frozenset({Role.SUPER_ADMIN, Role.ADMIN})


class VerificationStatus(StrEnum):
    """``users.verification_status``; staff rows are always ``APPROVED``."""

    PENDING = "PENDING"
    APPROVED = "APPROVED"
    REVOKED = "REVOKED"
    EXPIRED = "EXPIRED"


class RejectionCode(StrEnum):
    """``users.rejection_code``: the four ID-card reject reasons (business-rules.md Rule 5).

    ``PROGRAM_YEAR_MISMATCH`` was dropped with the programme and admission year (migration 0025
    turned stored ones into ``OTHER``); old audit rows may still name it.
    """

    PHOTO_UNCLEAR = "PHOTO_UNCLEAR"
    NOT_AU_ID = "NOT_AU_ID"
    NAME_MISMATCH = "NAME_MISMATCH"
    OTHER = "OTHER"


class BookingStatus(StrEnum):
    """``bookings.status``: a booking is confirmed or cancelled.

    There is no no-show (sports office, 14 Dec 2026): migration 0025 turned stored ``NO_SHOW``
    bookings into ``CANCELLED_BY_ADMIN``.
    """

    CONFIRMED = "CONFIRMED"
    CANCELLED_BY_USER = "CANCELLED_BY_USER"
    CANCELLED_BY_ADMIN = "CANCELLED_BY_ADMIN"


class QuotaScope(StrEnum):
    """``system_settings.quota_scope``: whether the daily quota counts per sport or per court."""

    PER_SPORT = "per_sport"
    PER_COURT = "per_court"


class EmailTemplate(StrEnum):
    """``email_outbox.template``: the only four emails students get (business-rules.md Rule 7)."""

    VERIFICATION_APPROVED = "VERIFICATION_APPROVED"
    # Any change to REVOKED, including an ID-card rejection; carries the reason.
    VERIFICATION_REVOKED = "VERIFICATION_REVOKED"
    VERIFICATION_EXPIRING = "VERIFICATION_EXPIRING"
    # Staff cancel, block preemption, sport/court closure, revocation, ID-photo deletion and a
    # shortened verified_until; carries the booking's cancellation_reason.
    BOOKING_CANCELLED_BY_ADMIN = "BOOKING_CANCELLED_BY_ADMIN"


class EmailStatus(StrEnum):
    """``email_outbox.status``: the worker moves ``PENDING`` rows to ``SENT`` or ``FAILED``."""

    PENDING = "PENDING"
    SENT = "SENT"
    FAILED = "FAILED"


class JobRunStatus(StrEnum):
    """``job_runs.status``: one row per daily job and IST day (#78)."""

    RUNNING = "RUNNING"
    SUCCEEDED = "SUCCEEDED"
    FAILED = "FAILED"


class AuditAction(StrEnum):
    """``audit_logs.action_type``: one value per kind of staff mutation (logging.md).

    Unlike the enums above it is stored as plain ``VARCHAR`` with no ``CHECK``, so adding an
    action needs no migration. Never rename or remove a value: audit rows are immutable and keep
    the old one.
    """

    ID_APPROVED = "ID_APPROVED"
    ID_BULK_APPROVED = "ID_BULK_APPROVED"
    # Any change to REVOKED (an ID-card rejection or a later revocation), with the reason.
    ID_REJECTED = "ID_REJECTED"
    # verified_until set or extended (old rows: also a programme / admission year correction).
    VERIFICATION_UPDATED = "VERIFICATION_UPDATED"
    # Revoking an approved student's access; rejecting a PENDING one is ID_REJECTED.
    ACCESS_REVOKED = "ACCESS_REVOKED"
    ID_PHOTOS_DELETED = "ID_PHOTOS_DELETED"
    # A student's own action: they accepted the current terms and conditions
    # (the step before sending ID photos, and again when the rules change).
    TERMS_ACCEPTED = "TERMS_ACCEPTED"
    # Retired with the no-show (migration 0025); kept because old audit rows use them.
    BOOKING_NO_SHOW = "BOOKING_NO_SHOW"
    BOOKING_NO_SHOW_UNDONE = "BOOKING_NO_SHOW_UNDONE"
    BOOKING_CANCELLED_BY_STAFF = "BOOKING_CANCELLED_BY_STAFF"
    BOOKING_MANUAL_CREATED = "BOOKING_MANUAL_CREATED"
    # A staff member booked a court for themselves, or cancelled that booking (ADR-017).
    BOOKING_STAFF_SELF_CREATED = "BOOKING_STAFF_SELF_CREATED"
    BOOKING_STAFF_SELF_CANCELLED = "BOOKING_STAFF_SELF_CANCELLED"
    BLOCK_CREATED = "BLOCK_CREATED"
    BLOCK_UPDATED = "BLOCK_UPDATED"
    BLOCK_DELETED = "BLOCK_DELETED"
    SETTINGS_UPDATED = "SETTINGS_UPDATED"
    # A Super admin published new rules & regulations: a new terms version (R3, #89).
    TERMS_PUBLISHED = "TERMS_PUBLISHED"
    # A Super admin published a new version of the privacy notice (21 Dec 2026).
    PRIVACY_PUBLISHED = "PRIVACY_PUBLISHED"
    SPORT_CREATED = "SPORT_CREATED"
    SPORT_UPDATED = "SPORT_UPDATED"
    VENUE_CREATED = "VENUE_CREATED"
    # Includes capacity changes and opening or closing a court.
    VENUE_UPDATED = "VENUE_UPDATED"
    # Programmes are no longer collected (migration 0025); kept because old audit rows use them.
    PROGRAM_CREATED = "PROGRAM_CREATED"
    PROGRAM_UPDATED = "PROGRAM_UPDATED"
    STAFF_ADDED = "STAFF_ADDED"
    STAFF_ROLE_CHANGED = "STAFF_ROLE_CHANGED"
    STAFF_REMOVED = "STAFF_REMOVED"
    # System actions (audit_logs.actor_id is NULL): the first staff row seeded at startup, and a
    # Super admin granted from the command line.
    STAFF_BOOTSTRAPPED = "STAFF_BOOTSTRAPPED"
    SUPER_ADMIN_GRANTED_CLI = "SUPER_ADMIN_GRANTED_CLI"
    # System action (#151): one row per batch of the daily retention job, with counts only.
    PERSONAL_DATA_DELETED = "PERSONAL_DATA_DELETED"
    # A FAILED email put back to PENDING by a Super admin (target email_outbox) or, with
    # actor_id NULL, by the outbox CLI (#81).
    EMAIL_RETRIED = "EMAIL_RETRIED"


class AuditTarget(StrEnum):
    """``audit_logs.target_type``: what ``target_id`` points at (``VARCHAR``, no ``CHECK``)."""

    USER = "user"
    BOOKING = "booking"
    ADMIN_BLOCK = "admin_block"
    # A whole recurring series: target_id is its recurrence_group_id.
    BLOCK_SERIES = "block_series"
    # The singleton row: target_id is "1".
    SYSTEM_SETTINGS = "system_settings"
    # A published terms version (rules & regulations): target_id is the version.
    TERMS = "terms"
    # A published privacy notice version: target_id is the version.
    PRIVACY_NOTICE = "privacy_notice"
    SPORT = "sport"
    VENUE = "venue"
    PROGRAM = "program"
    # A daily worker job (#78): target_id is the job name, e.g. "purge_expired_personal_data".
    DAILY_JOB = "daily_job"
    # An email_outbox row (#81); target_id is its UUID.
    EMAIL_OUTBOX = "email_outbox"
