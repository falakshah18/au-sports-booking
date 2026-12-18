-- Least-privilege roles on Cloud SQL (#296): the Cloud SQL counterpart of
-- deploy/postgres/init/01-roles.sh, which needs a real superuser that Cloud SQL does not give.
--
-- Run by setup.sh as the built-in `postgres` user (a member of cloudsqlsuperuser, not a real
-- superuser). It creates both login roles itself, so `postgres` holds ADMIN on them (PostgreSQL
-- 16) and can alter them; it sets no password. setup.sh then sets the passwords with
-- `gcloud sql users set-password`, so they go through the Cloud SQL API and never through SQL or
-- its logs. Idempotent: safe to run again.
--
--   psql ... --set owner_user=au_sports_owner --set app_user=au_sports_app --set db_name=au_sports
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE %I LOGIN NOCREATEDB NOCREATEROLE', r)
FROM unnest(ARRAY[:'owner_user', :'app_user']) AS r
WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = r)
\gexec

-- Never a member of cloudsqlsuperuser (which has CREATEROLE and CREATEDB).
SELECT format('REVOKE cloudsqlsuperuser FROM %I', r)
FROM unnest(ARRAY[:'owner_user', :'app_user']) AS r
WHERE pg_has_role(r, 'cloudsqlsuperuser', 'MEMBER')
\gexec

ALTER ROLE :"owner_user" WITH LOGIN NOCREATEDB NOCREATEROLE;
ALTER ROLE :"app_user" WITH LOGIN NOCREATEDB NOCREATEROLE;
ALTER ROLE :"app_user" SET statement_timeout = '15s';
ALTER ROLE :"app_user" SET idle_in_transaction_session_timeout = '30s';

-- postgres must be able to act as the owner role to hand it the database and schema.
-- (PostgreSQL 16 makes the creator a member with ADMIN but without SET, hence the explicit grant.)
SELECT format('GRANT %I TO current_user WITH INHERIT TRUE, SET TRUE', :'owner_user')
WHERE NOT pg_has_role(current_user, :'owner_user', 'SET')
\gexec

ALTER DATABASE :"db_name" OWNER TO :"owner_user";
REVOKE ALL ON DATABASE :"db_name" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db_name" TO :"app_user";
ALTER SCHEMA public OWNER TO :"owner_user";
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_user" IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_user" IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_user";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"app_user";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_user";
SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.alembic_version FROM %I',
              :'app_user')
WHERE to_regclass('public.alembic_version') IS NOT NULL
\gexec
SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM %I', :'app_user')
WHERE to_regclass('public.audit_logs') IS NOT NULL
\gexec
