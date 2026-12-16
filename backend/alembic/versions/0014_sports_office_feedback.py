"""Sports office feedback (14 Dec 2026): two staff roles, no no-shows, no programme, terms

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-17 10:00:00.000000

The sports office reviewed the app and decided (14 Dec 2026):

* **Two staff roles.** ``reception_admin`` is renamed ``admin``; ``view_only`` is retired. Each
  ``view_only`` row loses staff access as ``DELETE /admin/staff/{id}`` takes it away: it becomes
  a ``PENDING`` student with no ``verified_until`` or reminder stamp, its ``CONFIRMED`` bookings
  that have not ended become ``CANCELLED_BY_ADMIN`` with the staff-removal reason, and a
  ``STAFF_REMOVED`` audit row with no actor (a system action, 0009) records it. Unlike the API it
  never deletes an unused invitation: a migration cannot see ``SUPER_ADMIN_EMAILS``, and a
  deleted invitation for a listed address would be bootstrapped as a Super admin at first
  sign-in. No email is sent. ``ck_users_role`` lists the three roles.
* **Admins always review IDs.** ``system_settings.id_approver_roles`` and its CHECK are dropped.
* **No no-shows.** Every ``NO_SHOW`` booking becomes ``CANCELLED_BY_ADMIN`` (reason "Marked as a
  no-show" unless it already had one; ``ck_bookings_admin_cancel_has_reason``), so it no longer
  uses quota. ``bookings.no_show_at`` / ``no_show_by``, ``ck_bookings_no_show_at`` and
  ``system_settings.no_show_after_mins`` are dropped; ``ck_bookings_status`` and
  ``ck_system_settings_non_negative`` lose their no-show parts, and the quota index
  ``idx_bookings_user_date_sport`` now covers ``CONFIRMED`` only. The partial unique indexes
  only ever look at ``CONFIRMED`` rows, so the conversion cannot break them.
* **No programme or admission year.** ``PROGRAM_YEAR_MISMATCH`` rejections become ``OTHER``; the
  student keeps their stored message, or reads "Programme or year did not match" when there was
  none (``OTHER`` always carries a message). ``ck_users_rejection_code`` drops the value. The
  ``programs`` table and ``users.program_id`` / ``admission_year`` stay, unwritten.
* **Whole-court booking** (decision #61, #153): one student books a whole court for their group.
  The shared-capacity schema stays; every court gets ``capacity = 1``. Bookings already made keep
  their ``spot_no`` (as after any capacity cut).
* **Terms and conditions.** ``system_settings.terms_text`` (``NOT NULL``, a placeholder until the
  sports office writes them, 1-20000 characters) and ``users.terms_accepted_at`` (``NULL`` = must
  accept, so every approved student is asked once).

The downgrade restores the old schema (with ``reception_admin`` for ``admin``, and the 0007 /
0013 defaults for the dropped settings) but not the data the upgrade folded away: retired View
only accounts stay students, converted no-shows stay cancelled, converted rejections stay
``OTHER`` and courts keep ``capacity = 1``.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "0014"
down_revision: str | Sequence[str] | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Must equal app.services.staff.STAFF_REMOVED_BOOKING_REASON.
STAFF_REMOVED_BOOKING_REASON = "Your staff access was removed by the sports office."
NO_SHOW_REASON = "Marked as a no-show"
PROGRAM_YEAR_MESSAGE = "Programme or year did not match"
# Must equal app.core.terms.DEFAULT_TERMS_TEXT (alembic check compares the defaults).
DEFAULT_TERMS_TEXT = (
    "These terms will be added by the sports office. Until then: play safely, respect the "
    "courts and other players, and follow staff instructions."
)
TERMS_MAX_LENGTH = 20000

ROLE_CHECK = "role IN ('student', 'super_admin', 'admin')"
OLD_ROLE_CHECK = "role IN ('student', 'super_admin', 'reception_admin', 'view_only')"
REJECTION_CHECK = (
    "rejection_code IS NULL OR rejection_code IN "
    "('PHOTO_UNCLEAR', 'NOT_AU_ID', 'NAME_MISMATCH', 'OTHER')"
)
OLD_REJECTION_CHECK = (
    "rejection_code IS NULL OR rejection_code IN "
    "('PHOTO_UNCLEAR', 'NOT_AU_ID', 'NAME_MISMATCH', 'PROGRAM_YEAR_MISMATCH', 'OTHER')"
)
STATUS_CHECK = "status IN ('CONFIRMED', 'CANCELLED_BY_USER', 'CANCELLED_BY_ADMIN')"
OLD_STATUS_CHECK = "status IN ('CONFIRMED', 'CANCELLED_BY_USER', 'CANCELLED_BY_ADMIN', 'NO_SHOW')"
NO_SHOW_AT_CHECK = "(status = 'NO_SHOW') = (no_show_at IS NOT NULL)"
QUOTA_INDEX_WHERE = "status = 'CONFIRMED'"
OLD_QUOTA_INDEX_WHERE = "status IN ('CONFIRMED', 'NO_SHOW')"
NON_NEGATIVE_CHECK = (
    "walk_in_cutoff_mins >= 0 AND self_cancel_cutoff_mins >= 0 "
    "AND advance_booking_days >= 0 AND expiry_reminder_days >= 0"
)
OLD_NON_NEGATIVE_CHECK = (
    "walk_in_cutoff_mins >= 0 AND self_cancel_cutoff_mins >= 0 "
    "AND advance_booking_days >= 0 AND no_show_after_mins >= 0 "
    "AND expiry_reminder_days >= 0"
)
TERMS_CHECK = f"char_length(terms_text) BETWEEN 1 AND {TERMS_MAX_LENGTH}"
# The CHECK from migration 0013.
APPROVER_ROLES_CHECK = (
    "array_ndims(id_approver_roles) = 1 "
    "AND id_approver_roles @> ARRAY['super_admin']::text[] "
    "AND id_approver_roles <@ ARRAY['super_admin', 'reception_admin']::text[] "
    "AND cardinality(id_approver_roles) "
    "= CASE WHEN 'reception_admin' = ANY (id_approver_roles) THEN 2 ELSE 1 END"
)

# Each View only member: their not-ended bookings are cancelled and one system audit row lists
# them, as DELETE /admin/staff/{id} records a removal (app/services/staff.py).
RETIRE_VIEW_ONLY = sa.text(
    """
    WITH retired AS (
        SELECT id FROM users WHERE role = 'view_only'
    ),
    cancelled AS (
        UPDATE bookings AS b
        SET status = 'CANCELLED_BY_ADMIN', cancellation_reason = :reason
        FROM retired
        WHERE b.user_id = retired.id AND b.status = 'CONFIRMED' AND b.end_time > now()
        RETURNING b.user_id, b.id
    ),
    per_user AS (
        SELECT user_id, jsonb_agg(id::text ORDER BY id::text) AS ids
        FROM cancelled
        GROUP BY user_id
    )
    INSERT INTO audit_logs (actor_id, action_type, target_type, target_id, details)
    SELECT
        NULL,
        'STAFF_REMOVED',
        'user',
        retired.id::text,
        jsonb_build_object(
            'before', jsonb_build_object('role', 'view_only'),
            'after', jsonb_build_object('role', 'student'),
            'reason', 'The View only role was retired by the sports office.'
        )
        || CASE
            WHEN per_user.ids IS NULL THEN '{}'::jsonb
            ELSE jsonb_build_object('cancelled_booking_ids', per_user.ids)
        END
    FROM retired
    LEFT JOIN per_user ON per_user.user_id = retired.id
    """
).bindparams(reason=STAFF_REMOVED_BOOKING_REASON)


def upgrade() -> None:
    """Apply the 14 Dec 2026 decisions; see the module docstring."""
    # Roles: admin for reception_admin; View only members lose staff access.
    op.drop_constraint(op.f("ck_users_role"), "users", type_="check")
    op.execute("UPDATE users SET role = 'admin' WHERE role = 'reception_admin'")
    op.execute(RETIRE_VIEW_ONLY)
    op.execute(
        "UPDATE users SET role = 'student', verification_status = 'PENDING', "
        "verified_until = NULL, expiry_reminder_sent_at = NULL WHERE role = 'view_only'"
    )
    op.create_check_constraint(op.f("ck_users_role"), "users", ROLE_CHECK)

    # Admins always review IDs.
    op.drop_constraint(
        op.f("ck_system_settings_id_approver_roles_valid"), "system_settings", type_="check"
    )
    op.drop_column("system_settings", "id_approver_roles")

    # No no-shows.
    op.drop_constraint(op.f("ck_bookings_no_show_at"), "bookings", type_="check")
    op.execute(
        sa.text(
            "UPDATE bookings SET status = 'CANCELLED_BY_ADMIN', "
            "cancellation_reason = COALESCE(cancellation_reason, :reason) "
            "WHERE status = 'NO_SHOW'"
        ).bindparams(reason=NO_SHOW_REASON)
    )
    op.drop_constraint(op.f("ck_bookings_status"), "bookings", type_="check")
    op.create_check_constraint(op.f("ck_bookings_status"), "bookings", STATUS_CHECK)
    op.drop_constraint(op.f("fk_bookings_no_show_by_users"), "bookings", type_="foreignkey")
    op.drop_column("bookings", "no_show_by")
    op.drop_column("bookings", "no_show_at")
    op.drop_index(
        op.f("idx_bookings_user_date_sport"),
        table_name="bookings",
        postgresql_where=sa.text(OLD_QUOTA_INDEX_WHERE),
    )
    op.create_index(
        op.f("idx_bookings_user_date_sport"),
        "bookings",
        ["user_id", "booking_date", "sport_id"],
        unique=False,
        postgresql_where=sa.text(QUOTA_INDEX_WHERE),
    )
    op.drop_constraint(op.f("ck_system_settings_non_negative"), "system_settings", type_="check")
    op.drop_column("system_settings", "no_show_after_mins")
    op.create_check_constraint(
        op.f("ck_system_settings_non_negative"), "system_settings", NON_NEGATIVE_CHECK
    )

    # No programme or admission year.
    op.drop_constraint(op.f("ck_users_rejection_code"), "users", type_="check")
    op.execute(
        sa.text(
            "UPDATE users SET rejection_code = 'OTHER', "
            "rejection_message = COALESCE(rejection_message, :message) "
            "WHERE rejection_code = 'PROGRAM_YEAR_MISMATCH'"
        ).bindparams(message=PROGRAM_YEAR_MESSAGE)
    )
    op.create_check_constraint(op.f("ck_users_rejection_code"), "users", REJECTION_CHECK)

    # Whole-court booking.
    op.execute("UPDATE venues SET capacity = 1 WHERE capacity <> 1")

    # Terms and conditions.
    op.add_column(
        "system_settings",
        sa.Column(
            "terms_text",
            sa.Text(),
            server_default=sa.text(f"'{DEFAULT_TERMS_TEXT}'"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        op.f("ck_system_settings_terms_text_length"), "system_settings", TERMS_CHECK
    )
    op.add_column(
        "users", sa.Column("terms_accepted_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    """Restore the 0013 schema; the folded data stays as the upgrade left it."""
    op.drop_column("users", "terms_accepted_at")
    op.drop_constraint(
        op.f("ck_system_settings_terms_text_length"), "system_settings", type_="check"
    )
    op.drop_column("system_settings", "terms_text")

    op.drop_constraint(op.f("ck_users_rejection_code"), "users", type_="check")
    op.create_check_constraint(op.f("ck_users_rejection_code"), "users", OLD_REJECTION_CHECK)

    op.drop_constraint(op.f("ck_system_settings_non_negative"), "system_settings", type_="check")
    op.add_column(
        "system_settings",
        sa.Column("no_show_after_mins", sa.Integer(), server_default=sa.text("10"), nullable=False),
    )
    op.create_check_constraint(
        op.f("ck_system_settings_non_negative"), "system_settings", OLD_NON_NEGATIVE_CHECK
    )
    op.drop_index(
        op.f("idx_bookings_user_date_sport"),
        table_name="bookings",
        postgresql_where=sa.text(QUOTA_INDEX_WHERE),
    )
    op.create_index(
        op.f("idx_bookings_user_date_sport"),
        "bookings",
        ["user_id", "booking_date", "sport_id"],
        unique=False,
        postgresql_where=sa.text(OLD_QUOTA_INDEX_WHERE),
    )
    op.add_column("bookings", sa.Column("no_show_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("bookings", sa.Column("no_show_by", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f("fk_bookings_no_show_by_users"), "bookings", "users", ["no_show_by"], ["id"]
    )
    op.drop_constraint(op.f("ck_bookings_status"), "bookings", type_="check")
    op.create_check_constraint(op.f("ck_bookings_status"), "bookings", OLD_STATUS_CHECK)
    op.create_check_constraint(op.f("ck_bookings_no_show_at"), "bookings", NO_SHOW_AT_CHECK)

    op.add_column(
        "system_settings",
        sa.Column(
            "id_approver_roles",
            postgresql.ARRAY(sa.Text()),
            server_default=sa.text("'{super_admin,reception_admin}'"),
            nullable=False,
        ),
    )
    op.create_check_constraint(
        op.f("ck_system_settings_id_approver_roles_valid"), "system_settings", APPROVER_ROLES_CHECK
    )

    op.drop_constraint(op.f("ck_users_role"), "users", type_="check")
    op.execute("UPDATE users SET role = 'reception_admin' WHERE role = 'admin'")
    op.create_check_constraint(op.f("ck_users_role"), "users", OLD_ROLE_CHECK)
