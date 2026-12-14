"""anonymise_student_identity(): delete a student's name and email, audit rows included

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-14 12:00:00.000000

The personal-data retention job (#151, ADR-011) keeps a deleted student's row, bookings and audit
rows, but G29 (13 Dec 2026) says the audit rows must lose that student's name and email.
audit_logs is append-only (0008's trigger) and G36 takes UPDATE and DELETE on it away from the
app role, so the one permitted change goes through a SECURITY DEFINER function owned by the
migration role:

anonymise_student_identity(user_id uuid) RETURNS integer
    Reads the student's email and full name from users itself (the caller passes only the id, so
    it can never have arbitrary text removed from the log). In the audit rows about the student
    (target the user, or one of their bookings) it drops the keys email, full_name, name,
    student_name and student_email at any depth; in those rows and in any other row whose details
    contain the email, it replaces the email and the full name inside strings with "[deleted]"
    (case-insensitive, whole words only). Then it sets users.email to the tombstone
    deleted-<id as 32 hex digits>@deleted.invalid and full_name to NULL. Returns how many audit
    rows changed. Refuses (42501) an unknown id, a staff row and a row already anonymised.
    Nothing else of an audit row changes: id, actor, action, target and time stay.

audit_redact_jsonb(doc, patterns, drop_keys, depth) does the rewriting; it is a plain function.
Subtrees nested deeper than 64 levels (no helper writes them) are replaced by "[deleted]".

audit_logs_append_only() still rejects every DELETE, and every UPDATE except one that changes
details alone, made as the table's owner while the setting au_sports.audit_scrub is 'on'. Only
the function sets it, around its one UPDATE (set_config, transaction-local, switched off again
before it returns; an error rolls it back with the transaction). Anyone can set a custom setting,
but the app role is not the owner, so setting it itself achieves nothing.

Privileges: EXECUTE on the function is revoked from PUBLIC and granted to every role that may
INSERT audit rows (the app role); UPDATE, DELETE and TRUNCATE on audit_logs are revoked from every
role but the owner (G36). Role names are read from the table's ACL, as in 0011, so nothing here
depends on DB_APP_USER; deploy/postgres/init/01-roles.sh re-applies the REVOKE on a re-run.
Downgrade restores 0008's trigger function and drops both functions; the table privileges are not
given back (re-run 01-roles.sh, as for 0011).
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0018"
down_revision: str | Sequence[str] | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TRIGGER_FUNCTION_0008 = """
CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$
"""

TRIGGER_FUNCTION = """
CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    -- The one exception: anonymise_student_identity() rewriting details (G29). It runs as the
    -- table owner with au_sports.audit_scrub = 'on'; every other column must stay as it was.
    IF TG_OP = 'UPDATE'
       AND current_setting('au_sports.audit_scrub', true) = 'on'
       AND current_user = (
           SELECT pg_catalog.pg_get_userbyid(cls.relowner)
           FROM pg_catalog.pg_class AS cls
           WHERE cls.oid = TG_RELID
       )
       AND (pg_catalog.to_jsonb(NEW) - 'details') = (pg_catalog.to_jsonb(OLD) - 'details')
    THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$
"""

REDACT_FUNCTION = """
CREATE FUNCTION audit_redact_jsonb(doc jsonb, patterns text[], drop_keys text[], depth integer)
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    result jsonb;
    item record;
    str text;
    pattern text;
BEGIN
    IF depth > 64 AND jsonb_typeof(doc) IN ('object', 'array') THEN
        RETURN to_jsonb('[deleted]'::text);
    END IF;
    CASE jsonb_typeof(doc)
        WHEN 'object' THEN
            result := '{}'::jsonb;
            FOR item IN SELECT e.key, e.value FROM jsonb_each(doc) AS e LOOP
                CONTINUE WHEN lower(item.key) = ANY (drop_keys);
                result := result || jsonb_build_object(
                    item.key, public.audit_redact_jsonb(item.value, patterns, drop_keys, depth + 1)
                );
            END LOOP;
            RETURN result;
        WHEN 'array' THEN
            SELECT coalesce(
                       jsonb_agg(
                           public.audit_redact_jsonb(e.element, patterns, drop_keys, depth + 1)
                           ORDER BY e.position
                       ),
                       '[]'::jsonb
                   )
              INTO result
              FROM jsonb_array_elements(doc) WITH ORDINALITY AS e(element, position);
            RETURN result;
        WHEN 'string' THEN
            str := doc #>> '{}';
            FOREACH pattern IN ARRAY patterns LOOP
                str := regexp_replace(str, pattern, '[deleted]', 'gi');
            END LOOP;
            RETURN to_jsonb(str);
        ELSE
            RETURN doc;
    END CASE;
END;
$$
"""

ANONYMISE_FUNCTION = """
CREATE FUNCTION anonymise_student_identity(p_user_id uuid) RETURNS integer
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

PRIVILEGES = """
DO $$
DECLARE
    grantee regrole;
BEGIN
    REVOKE ALL ON FUNCTION public.anonymise_student_identity(uuid) FROM PUBLIC;
    FOR grantee IN
        SELECT DISTINCT acl.grantee::regrole
        FROM pg_catalog.pg_class AS cls
        CROSS JOIN LATERAL aclexplode(cls.relacl) AS acl
        WHERE cls.oid = 'public.audit_logs'::regclass
          AND acl.grantee <> 0
          AND acl.grantee <> cls.relowner
          AND acl.privilege_type = 'INSERT'
    LOOP
        EXECUTE format(
            'GRANT EXECUTE ON FUNCTION public.anonymise_student_identity(uuid) TO %s', grantee
        );
    END LOOP;
    FOR grantee IN
        SELECT DISTINCT acl.grantee::regrole
        FROM pg_catalog.pg_class AS cls
        CROSS JOIN LATERAL aclexplode(cls.relacl) AS acl
        WHERE cls.oid = 'public.audit_logs'::regclass
          AND acl.grantee <> 0
          AND acl.grantee <> cls.relowner
          AND acl.privilege_type IN ('UPDATE', 'DELETE', 'TRUNCATE')
    LOOP
        EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM %s', grantee);
    END LOOP;
    REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM PUBLIC;
END
$$;
"""


def upgrade() -> None:
    """Add the scrub exception to the trigger, the two functions and G36's privileges."""
    op.execute(TRIGGER_FUNCTION)
    op.execute(REDACT_FUNCTION)
    op.execute(ANONYMISE_FUNCTION)
    op.execute(PRIVILEGES)


def downgrade() -> None:
    """Back to 0008's trigger function; drop both functions. Table privileges are not restored.

    Re-run 01-roles.sh to give the app role UPDATE and DELETE on audit_logs back; the trigger
    rejects both anyway.
    """
    op.execute(TRIGGER_FUNCTION_0008)
    op.execute("DROP FUNCTION anonymise_student_identity(uuid)")
    op.execute("DROP FUNCTION audit_redact_jsonb(jsonb, text[], text[], integer)")
