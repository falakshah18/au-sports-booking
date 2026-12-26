"""indexes for real volume; the identity purge stops reading every audit row

Revision ID: 0030
Revises: 0029
Create Date: 2026-12-25 22:30:00.000000

Measured on a year of data (80,000 bookings, 300,000 audit rows), 25 Dec 2026:

- ``anonymise_student_identity()`` read and lower-cased every audit row for every student
  (6 to 7 s each at 1 vCPU), so a night's batch of 100 could not finish inside the request or
  the statement timeout, and the same batch was retried the next night. Each arm of its search
  now has an index (the function's behaviour is unchanged).
- ``idx_audit_logs_target``: the Activity log's target filter.
- ``idx_bookings_user_start``: a student's own past bookings, newest first.
- ``idx_bookings_date``: the staff Home numbers, which need two days, not every booking.
- ``idx_email_outbox_created``: the email list, newest first.
- ``ck_bookings_at_most_a_day``: a booking is one slot inside one day's opening hours. The
  overlap queries rely on it to look back one day instead of through the whole history.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0030"
down_revision: str | Sequence[str] | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SPAN_CONSTRAINT = "ck_bookings_at_most_a_day"
SPAN_CHECK = "end_time - start_time <= interval '24 hours'"
HAS_AT = "strpos(details::text, '@') > 0"

# (name, table, columns, partial index condition)
INDEXES: tuple[tuple[str, str, list[str | sa.TextClause], sa.TextClause | None], ...] = (
    ("idx_audit_logs_target", "audit_logs", ["target_type", "target_id"], None),
    ("idx_audit_logs_details_with_at", "audit_logs", ["id"], sa.text(HAS_AT)),
    (
        "idx_bookings_user_start",
        "bookings",
        ["user_id", sa.text("start_time DESC"), sa.text("id DESC")],
        None,
    ),
    ("idx_bookings_date", "bookings", ["booking_date"], None),
    ("idx_email_outbox_created", "email_outbox", [sa.text("created_at DESC"), "id"], None),
)

# ``CREATE OR REPLACE`` keeps the function's owner and grants (migration 0018).
SCRUB_WITH_INDEXES = """
CREATE OR REPLACE FUNCTION anonymise_student_identity(p_user_id uuid) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_email text;
    v_name text;
    v_role text;
    v_target text := p_user_id::text;
    v_patterns text[] := ARRAY[]::text[];
    v_changed integer;
BEGIN
    SELECT u.email, u.full_name, u.role INTO v_email, v_name, v_role
      FROM public.users AS u
     WHERE u.id = p_user_id
       FOR UPDATE;
    IF NOT FOUND OR v_role <> 'student' OR v_email LIKE '%@deleted.invalid' THEN
        RAISE EXCEPTION 'anonymise_student_identity: not an identifiable student'
              USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Each identifier as a literal regular expression that is not part of a longer word
    -- (lookbehind and lookahead), so "Al" never matches inside "all".
    v_patterns := v_patterns || (
        '(?<![[:alnum:]_])'
        || regexp_replace(v_email, '([^[:alnum:][:space:]])', '\\\\\\1', 'g')
        || '(?![[:alnum:]_])'
    );
    IF length(btrim(coalesce(v_name, ''))) >= 2 THEN
        v_patterns := v_patterns || (
            '(?<![[:alnum:]_])'
            || regexp_replace(btrim(v_name), '([^[:alnum:][:space:]])', '\\\\\\1', 'g')
            || '(?![[:alnum:]_])'
        );
    END IF;

    PERFORM set_config('au_sports.audit_scrub', 'on', true);
    WITH scrubbed AS (
        SELECT l.id,
               public.audit_redact_jsonb(
                   l.details,
                   v_patterns,
                   CASE WHEN l.target_type = 'user' AND l.target_id = v_target
                        THEN ARRAY['email', 'full_name', 'name', 'student_name', 'student_email']
                        ELSE ARRAY[]::text[]
                   END,
                   0
               ) AS details
          FROM public.audit_logs AS l
         -- Each arm has an index (migration 0030). Without one, every student costs a read of
         -- every audit row, which the nightly purge cannot afford.
         WHERE (l.target_type = 'user' AND l.target_id = v_target)
            OR (l.target_type = 'booking' AND l.target_id = ANY (ARRAY(
                   SELECT b.id::text FROM public.bookings AS b WHERE b.user_id = p_user_id
               )))
            -- An email has an "@", so only a row with one can quote it.
            OR (strpos(l.details::text, '@') > 0
                AND strpos(lower(l.details::text), lower(v_email)) > 0)
    )
    UPDATE public.audit_logs AS a
       SET details = s.details
      FROM scrubbed AS s
     WHERE a.id = s.id
       -- Lets the rows be found by primary key instead of by reading the whole table.
       AND a.id = ANY (ARRAY(SELECT c.id FROM scrubbed AS c))
       AND a.details IS DISTINCT FROM s.details;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    PERFORM set_config('au_sports.audit_scrub', 'off', true);

    UPDATE public.users
       SET email = 'deleted-' || replace(p_user_id::text, '-', '') || '@deleted.invalid',
           full_name = NULL
     WHERE id = p_user_id;
    RETURN v_changed;
END;
$$
"""

# The function exactly as migration 0018 created it, for the downgrade.
SCRUB_FROM_0018 = """
CREATE OR REPLACE FUNCTION anonymise_student_identity(p_user_id uuid) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    v_email text;
    v_name text;
    v_role text;
    v_target text := p_user_id::text;
    v_patterns text[] := ARRAY[]::text[];
    v_changed integer;
BEGIN
    SELECT u.email, u.full_name, u.role INTO v_email, v_name, v_role
      FROM public.users AS u
     WHERE u.id = p_user_id
       FOR UPDATE;
    IF NOT FOUND OR v_role <> 'student' OR v_email LIKE '%@deleted.invalid' THEN
        RAISE EXCEPTION 'anonymise_student_identity: not an identifiable student'
              USING ERRCODE = 'insufficient_privilege';
    END IF;

    -- Each identifier as a literal regular expression that is not part of a longer word
    -- (lookbehind and lookahead), so "Al" never matches inside "all".
    v_patterns := v_patterns || (
        '(?<![[:alnum:]_])'
        || regexp_replace(v_email, '([^[:alnum:][:space:]])', '\\\\\\1', 'g')
        || '(?![[:alnum:]_])'
    );
    IF length(btrim(coalesce(v_name, ''))) >= 2 THEN
        v_patterns := v_patterns || (
            '(?<![[:alnum:]_])'
            || regexp_replace(btrim(v_name), '([^[:alnum:][:space:]])', '\\\\\\1', 'g')
            || '(?![[:alnum:]_])'
        );
    END IF;

    PERFORM set_config('au_sports.audit_scrub', 'on', true);
    WITH scrubbed AS (
        SELECT l.id,
               public.audit_redact_jsonb(
                   l.details,
                   v_patterns,
                   CASE WHEN l.target_type = 'user' AND l.target_id = v_target
                        THEN ARRAY['email', 'full_name', 'name', 'student_name', 'student_email']
                        ELSE ARRAY[]::text[]
                   END,
                   0
               ) AS details
          FROM public.audit_logs AS l
         WHERE (l.target_type = 'user' AND l.target_id = v_target)
            OR (l.target_type = 'booking' AND l.target_id IN (
                   SELECT b.id::text FROM public.bookings AS b WHERE b.user_id = p_user_id
               ))
            OR strpos(lower(l.details::text), lower(v_email)) > 0
    )
    UPDATE public.audit_logs AS a
       SET details = s.details
      FROM scrubbed AS s
     WHERE a.id = s.id
       AND a.details IS DISTINCT FROM s.details;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    PERFORM set_config('au_sports.audit_scrub', 'off', true);

    UPDATE public.users
       SET email = 'deleted-' || replace(p_user_id::text, '-', '') || '@deleted.invalid',
           full_name = NULL
     WHERE id = p_user_id;
    RETURN v_changed;
END;
$$
"""


def upgrade() -> None:
    """Add the CHECK and the indexes, then replace the scrub function.

    The deploy migrates while the old revision serves, and its transactions take these tables in
    different orders. So every statement here commits on its own: the migration never holds one
    table's lock while it waits for another's, which a deadlock needs. The indexes are built
    ``CONCURRENTLY``, which stops neither reads nor writes. A failed run can be run again.
    """
    with op.get_context().autocommit_block():
        # Waiting for the table to itself queues every new booking read behind the wait, so give
        # up (and fail the deploy) if someone's open transaction is in the way.
        op.execute("SET lock_timeout = '5s'")
        op.execute(f"ALTER TABLE bookings DROP CONSTRAINT IF EXISTS {SPAN_CONSTRAINT}")
        # NOT VALID locks the table for an instant; VALIDATE reads it while bookings carry on.
        op.execute(
            f"ALTER TABLE bookings ADD CONSTRAINT {SPAN_CONSTRAINT} CHECK ({SPAN_CHECK}) NOT VALID"
        )
        op.execute(f"ALTER TABLE bookings VALIDATE CONSTRAINT {SPAN_CONSTRAINT}")
        op.execute("RESET lock_timeout")  # a concurrent build waits without blocking anyone
        for name, table, columns, where in INDEXES:
            # An interrupted concurrent build leaves an unusable index under the name.
            op.drop_index(name, table_name=table, if_exists=True, postgresql_concurrently=True)
            op.create_index(
                name, table, columns, postgresql_where=where, postgresql_concurrently=True
            )
        op.execute(SCRUB_WITH_INDEXES)


def downgrade() -> None:
    """Restore the 0018 function and drop what ``upgrade`` added."""
    op.execute(SCRUB_FROM_0018)
    op.drop_constraint(op.f(SPAN_CONSTRAINT), "bookings", type_="check")
    op.drop_index("idx_email_outbox_created", table_name="email_outbox")
    op.drop_index("idx_bookings_date", table_name="bookings")
    op.drop_index("idx_bookings_user_start", table_name="bookings")
    op.drop_index("idx_audit_logs_details_with_at", table_name="audit_logs")
    op.drop_index("idx_audit_logs_target", table_name="audit_logs")
