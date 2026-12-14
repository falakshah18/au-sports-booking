"""audit_logs: no UPDATE, DELETE or TRUNCATE for any role but its owner

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-14 18:00:00.000000

Security review LOG-2 (#101). The append-only trigger from 0008 already refuses UPDATE and
DELETE, but the default privileges in deploy/postgres/init/01-roles.sh still hand the app role
SELECT, INSERT, UPDATE and DELETE on every table, audit_logs included. This revokes UPDATE,
DELETE and TRUNCATE on audit_logs from every role except the table's owner (the role the
migrations run as), the same way 0011 does for alembic_version. INSERT and SELECT stay. Role
names are read from the table's ACL, so nothing depends on DB_APP_USER. 01-roles.sh re-applies
the REVOKE whenever it is re-run.
"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0021"
down_revision: str | Sequence[str] | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

REVOKE_WRITES = """
DO $$
DECLARE
    grantee regrole;
BEGIN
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
    """Leave other roles only SELECT and INSERT on audit_logs."""
    op.execute(REVOKE_WRITES)


def downgrade() -> None:
    """Privileges are not restored: re-run 01-roles.sh to grant the app role row access again."""
