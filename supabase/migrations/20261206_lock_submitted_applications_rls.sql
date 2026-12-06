-- CONTINUUM Security Migration: Lock Submitted Student Applications via RLS
-- Target table: public.student_applications
-- Scope:
--   1. Harden UPDATE RLS policy ("Users update own application") so authenticated
--      owners can ONLY update rows whose existing workflow_status = 'in_progress',
--      while preserving normal editing ('in_progress' -> 'in_progress') and the
--      legitimate one-way submission transition ('in_progress' -> 'submitted').
--   2. Harden DELETE RLS policy ("Users delete own application") so authenticated
--      owners can ONLY delete rows whose existing workflow_status = 'in_progress'
--      and CANNOT delete applications once workflow_status = 'submitted'.
--   3. Preserve strict cross-user isolation (auth.uid() = user_id) for all rows.
--   4. Defensively keep RLS enabled on public.student_applications without altering
--      SELECT/INSERT policies, existing rows, application_snapshots, user_devices,
--      table grants, or private Storage policies.
--
-- Safe to rerun (idempotent). Does not modify or delete any existing application records.

BEGIN;

-- 1. Defensively ensure Row Level Security remains enabled on public.student_applications
ALTER TABLE public.student_applications ENABLE ROW LEVEL SECURITY;

-- 2. Harden UPDATE policy:
--    - USING checks the EXISTING row before update:
--        * Caller must be authenticated and own the row (auth.uid() = user_id)
--        * Existing row must still be 'in_progress' (blocks modifying or un-submitting 'submitted' rows)
--    - WITH CHECK validates the NEW row after update:
--        * Ownership remains bound to auth.uid()
--        * Target workflow_status must be 'in_progress' (normal draft save) or 'submitted' (legitimate submission)
DROP POLICY IF EXISTS "Users update own application" ON public.student_applications;
CREATE POLICY "Users update own application"
  ON public.student_applications
  FOR UPDATE
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() = user_id
    AND workflow_status = 'in_progress'
  )
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth.uid() = user_id
    AND workflow_status IN ('in_progress', 'submitted')
  );

-- 3. Harden DELETE policy:
--    - USING checks the EXISTING row before deletion:
--        * Caller must be authenticated and own the row (auth.uid() = user_id)
--        * Existing row must still be 'in_progress' (blocks deleting 'submitted' applications)
DROP POLICY IF EXISTS "Users delete own application" ON public.student_applications;
CREATE POLICY "Users delete own application"
  ON public.student_applications
  FOR DELETE
  TO authenticated
  USING (
    auth.uid() IS NOT NULL
    AND auth.uid() = user_id
    AND workflow_status = 'in_progress'
  );

COMMIT;
