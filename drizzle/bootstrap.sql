-- What a hosted Supabase project provides before migration 0000, for a plain PostgreSQL
-- database (Railway, or PGlite locally). With this in place the numbered migrations run
-- unchanged: the same roles, the same default privileges, the same auth.uid() for the
-- row-level security policies.
--
-- The migration runner (src/lib/db/migrate.ts) applies this once, as the first entry, before
-- 0000. Do not run it again by hand: its default privileges are narrowed later by 0007/0008.

-- Roles. The server connects as the database owner and switches to one of these inside each
-- transaction (SET LOCAL ROLE), so the policies and grants of the migrations apply.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
  END IF;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT anon, authenticated, service_role TO %I', current_user);
END
$$;

-- Supabase's default privileges in the public schema. 0007 and 0008 narrow them.
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;

-- The auth schema: the users table the profiles refer to (its sign-in columns come with
-- migration 0014), and auth.uid(), the signed-in user's id. The server sets it per
-- transaction with set_config('request.jwt.claim.sub', <user id>, true).
CREATE SCHEMA IF NOT EXISTS auth;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid()
);
REVOKE ALL ON auth.users FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE auth.users ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
REVOKE ALL ON FUNCTION auth.uid() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

-- Migration 0005 adds time_blocks to Supabase's realtime publication. Nothing reads it here
-- (live updates go through the app server), but the migration needs it to exist.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    CREATE PUBLICATION supabase_realtime;
  END IF;
END
$$;
