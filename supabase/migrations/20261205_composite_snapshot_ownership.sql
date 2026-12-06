-- CONTINUUM Security Migration: Composite Snapshot Ownership Enforcement
-- Target tables: public.student_applications, public.application_snapshots
-- Scope:
--   1. Abort if any existing application_snapshots rows violate composite (application_id, user_id) ownership.
--   2. Add UNIQUE (id, user_id) on public.student_applications (if not already present).
--   3. Add composite FK (application_id, user_id) -> public.student_applications(id, user_id) ON DELETE CASCADE.
--   4. Drop legacy single-column FK (application_id) -> public.student_applications(id).
--   5. Strengthen public.application_snapshots INSERT RLS policy while preserving SELECT RLS policy.
--
-- Safe to rerun (idempotent). Does not modify application data, delete records,
-- or alter unrelated tables, policies, or Storage configuration.

BEGIN;

-- 1. Pre-flight data integrity check: never silently ignore or delete invalid rows.
--    Aborts the entire transaction if any snapshot row references a missing application
--    or has a user_id that does not match its parent student_applications row.
DO $$
DECLARE
  v_invalid_count bigint;
BEGIN
  SELECT count(*)
  INTO v_invalid_count
  FROM public.application_snapshots s
  LEFT JOIN public.student_applications a
    ON a.id = s.application_id
   AND a.user_id = s.user_id
  WHERE a.id IS NULL;

  IF v_invalid_count > 0 THEN
    RAISE EXCEPTION
      'Migration aborted: % row(s) in public.application_snapshots violate composite (application_id, user_id) ownership against public.student_applications. Inspect and remediate these rows manually before re-running.',
      v_invalid_count
      USING ERRCODE = '23503';
  END IF;
END
$$;

-- 2. Add a composite unique constraint on public.student_applications(id, user_id)
--    if an equivalent unique constraint on (id, user_id) does not already exist.
DO $$
DECLARE
  v_has_unique boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class rel ON rel.oid = c.conrelid
    JOIN pg_catalog.pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'student_applications'
      AND c.contype = 'u'
      AND (
        SELECT array_agg(att.attname::text ORDER BY u.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_catalog.pg_attribute att
          ON att.attrelid = c.conrelid
         AND att.attnum = u.attnum
      ) = ARRAY['id', 'user_id']::text[]
  )
  INTO v_has_unique;

  IF NOT v_has_unique THEN
    ALTER TABLE public.student_applications
      ADD CONSTRAINT student_applications_id_user_id_key UNIQUE (id, user_id);
  END IF;
END
$$;

-- 3. Add the validated composite foreign key on public.application_snapshots(application_id, user_id)
--    referencing public.student_applications(id, user_id) ON DELETE CASCADE before removing
--    the legacy single-column foreign key so application_id is never unconstrained.
DO $$
DECLARE
  v_has_composite_fk boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class src_rel ON src_rel.oid = c.conrelid
    JOIN pg_catalog.pg_namespace src_nsp ON src_nsp.oid = src_rel.relnamespace
    JOIN pg_catalog.pg_class ref_rel ON ref_rel.oid = c.confrelid
    JOIN pg_catalog.pg_namespace ref_nsp ON ref_nsp.oid = ref_rel.relnamespace
    WHERE src_nsp.nspname = 'public'
      AND src_rel.relname = 'application_snapshots'
      AND ref_nsp.nspname = 'public'
      AND ref_rel.relname = 'student_applications'
      AND c.contype = 'f'
      AND c.confdeltype = 'c'
      AND c.convalidated = true
      AND (
        SELECT array_agg(att.attname::text ORDER BY u.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_catalog.pg_attribute att
          ON att.attrelid = c.conrelid
         AND att.attnum = u.attnum
      ) = ARRAY['application_id', 'user_id']::text[]
      AND (
        SELECT array_agg(att.attname::text ORDER BY u.ord)
        FROM unnest(c.confkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_catalog.pg_attribute att
          ON att.attrelid = c.confrelid
         AND att.attnum = u.attnum
      ) = ARRAY['id', 'user_id']::text[]
  )
  INTO v_has_composite_fk;

  IF NOT v_has_composite_fk THEN
    ALTER TABLE public.application_snapshots
      ADD CONSTRAINT application_snapshots_application_id_user_id_fkey
      FOREIGN KEY (application_id, user_id)
      REFERENCES public.student_applications (id, user_id)
      ON DELETE CASCADE;
  END IF;
END
$$;

-- 4. Drop any legacy single-column foreign key on public.application_snapshots(application_id)
--    referencing public.student_applications(id). Preserves user_id -> auth.users(id).
DO $$
DECLARE
  v_fk_name text;
BEGIN
  FOR v_fk_name IN
    SELECT c.conname
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class src_rel ON src_rel.oid = c.conrelid
    JOIN pg_catalog.pg_namespace src_nsp ON src_nsp.oid = src_rel.relnamespace
    JOIN pg_catalog.pg_class ref_rel ON ref_rel.oid = c.confrelid
    JOIN pg_catalog.pg_namespace ref_nsp ON ref_nsp.oid = ref_rel.relnamespace
    WHERE src_nsp.nspname = 'public'
      AND src_rel.relname = 'application_snapshots'
      AND ref_nsp.nspname = 'public'
      AND ref_rel.relname = 'student_applications'
      AND c.contype = 'f'
      AND (
        SELECT array_agg(att.attname::text ORDER BY u.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_catalog.pg_attribute att
          ON att.attrelid = c.conrelid
         AND att.attnum = u.attnum
      ) = ARRAY['application_id']::text[]
      AND (
        SELECT array_agg(att.attname::text ORDER BY u.ord)
        FROM unnest(c.confkey) WITH ORDINALITY AS u(attnum, ord)
        JOIN pg_catalog.pg_attribute att
          ON att.attrelid = c.confrelid
         AND att.attnum = u.attnum
      ) = ARRAY['id']::text[]
  LOOP
    EXECUTE format(
      'ALTER TABLE public.application_snapshots DROP CONSTRAINT %I',
      v_fk_name
    );
  END LOOP;
END
$$;

-- 5. Keep Row Level Security enabled on public.application_snapshots (idempotent).
ALTER TABLE public.application_snapshots ENABLE ROW LEVEL SECURITY;

-- 6. Strengthen the INSERT policy so authenticated users must own BOTH user_id and
--    the referenced application_id in public.student_applications.
--    The existing SELECT policy ("Users select own snapshots") is preserved untouched.
DROP POLICY IF EXISTS "Users insert own snapshots" ON public.application_snapshots;
CREATE POLICY "Users insert own snapshots"
  ON public.application_snapshots
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = user_id
    AND EXISTS (
      SELECT 1
      FROM public.student_applications a
      WHERE a.id = application_snapshots.application_id
        AND a.user_id = auth.uid()
    )
  );

COMMIT;
