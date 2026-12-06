-- CONTINUUM Least-Privilege Table Grants for Authenticated Students
-- Fixes PostgreSQL 42501 ("permission denied for table user_devices" / student_applications / application_snapshots)
-- for signed-in Supabase users WITHOUT disabling RLS or granting access to `anon`.
--
-- Safe to rerun (idempotent). Does not modify existing rows, RLS policies,
-- composite snapshot ownership constraints, or Storage configuration.

BEGIN;

-- 1. Ensure `anon` cannot access private student application tables directly
REVOKE ALL ON TABLE public.student_applications FROM anon;
REVOKE ALL ON TABLE public.application_snapshots FROM anon;
REVOKE ALL ON TABLE public.user_devices FROM anon;

-- 2. Grant schema USAGE and least-privilege table permissions to `authenticated`
--    (Row-level access remains strictly enforced by RLS policies scoped to auth.uid())
GRANT USAGE ON SCHEMA public TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.student_applications
  TO authenticated;

GRANT SELECT, INSERT
  ON TABLE public.application_snapshots
  TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.user_devices
  TO authenticated;

-- 3. Defensively keep Row Level Security enabled on all three tables
ALTER TABLE public.student_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.application_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_devices ENABLE ROW LEVEL SECURITY;

COMMIT;
