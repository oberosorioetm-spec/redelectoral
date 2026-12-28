-- 016_rls_defense_in_depth.sql: Additional defense-in-depth RLS, role enforcement, immutability, and default privileges.
-- Fully idempotent and non-destructive: safe to run multiple times on existing or fresh Supabase databases.

-- 1. Helper function returning the authenticated active user's role (fixed empty search_path).
CREATE OR REPLACE FUNCTION public.current_app_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.role
  FROM public.users u
  WHERE u.auth_user_id = (select auth.uid())
    AND u.blocked = false
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.current_app_user_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_app_user_role() TO authenticated, service_role;

-- 2. Close self-escalation on territory assignment tables: read-only for authenticated, mutations via service_role only.
REVOKE INSERT, UPDATE, DELETE ON TABLE public.leader_localities, public.coordinator_municipalities FROM PUBLIC, anon, authenticated;
DROP POLICY IF EXISTS leader_localities_insert_own ON public.leader_localities;
DROP POLICY IF EXISTS leader_localities_delete_own ON public.leader_localities;
DROP POLICY IF EXISTS coordinator_municipalities_insert_own ON public.coordinator_municipalities;
DROP POLICY IF EXISTS coordinator_municipalities_delete_own ON public.coordinator_municipalities;

-- 3. Strict immutability (append-only) for audit_logs and api_usage_logs.
REVOKE UPDATE, DELETE ON TABLE public.audit_logs, public.api_usage_logs FROM PUBLIC, anon, authenticated;

-- 4. Role-aware write policies on supporters (prevents witness or unauthorized roles from mutating supporters directly).
DROP POLICY IF EXISTS supporters_insert_own ON public.supporters;
CREATE POLICY supporters_insert_own
  ON public.supporters
  FOR INSERT
  TO authenticated
  WITH CHECK (
    campaign_id = public.current_app_campaign_id()
    AND registered_by_user_id = public.current_app_user_id()
    AND public.current_app_user_role() IN ('candidate', 'chief', 'coordinator', 'leader')
  );

DROP POLICY IF EXISTS supporters_update_own ON public.supporters;
CREATE POLICY supporters_update_own
  ON public.supporters
  FOR UPDATE
  TO authenticated
  USING (
    campaign_id = public.current_app_campaign_id()
    AND public.current_app_user_role() IN ('candidate', 'chief', 'coordinator', 'leader')
    AND (
      registered_by_user_id = public.current_app_user_id()
      OR assigned_leader_id = public.current_app_user_id()
    )
  )
  WITH CHECK (
    campaign_id = public.current_app_campaign_id()
    AND public.current_app_user_role() IN ('candidate', 'chief', 'coordinator', 'leader')
    AND (
      registered_by_user_id = public.current_app_user_id()
      OR assigned_leader_id = public.current_app_user_id()
    )
  );

DROP POLICY IF EXISTS supporters_delete_own ON public.supporters;
CREATE POLICY supporters_delete_own
  ON public.supporters
  FOR DELETE
  TO authenticated
  USING (
    campaign_id = public.current_app_campaign_id()
    AND registered_by_user_id = public.current_app_user_id()
    AND public.current_app_user_role() IN ('candidate', 'chief', 'coordinator', 'leader')
  );

-- 5. Re-affirm strict isolation on private tables and privileged SQL functions.
REVOKE ALL ON TABLE public.sessions, public.api_config FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.replace_leader_localities(bigint, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_leader_localities(bigint, bigint[]) TO service_role;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'password_hash'
  ) THEN
    EXECUTE 'REVOKE SELECT (password_hash), UPDATE (password_hash) ON public.users FROM PUBLIC, anon, authenticated';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'mfa_secret_enc'
  ) THEN
    EXECUTE 'REVOKE SELECT (mfa_secret_enc, mfa_recovery_hashes, mfa_last_step), UPDATE (mfa_secret_enc, mfa_enabled, mfa_recovery_hashes, mfa_last_step) ON public.users FROM PUBLIC, anon, authenticated';
  END IF;
END $$;

-- 6. Secure default privileges for future tables and functions in schema public.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

-- 7. Conditional Supabase Storage protection (no-op if storage.objects is absent or restricted).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'objects'
  ) THEN
    DROP POLICY IF EXISTS storage_deny_anon ON storage.objects;
    CREATE POLICY storage_deny_anon
      ON storage.objects
      FOR ALL
      TO anon
      USING (false)
      WITH CHECK (false);
  END IF;
EXCEPTION
  WHEN undefined_table OR insufficient_privilege THEN
    RAISE NOTICE 'Skipping storage.objects policy setup (table absent or insufficient privilege).';
END $$;

NOTIFY pgrst, 'reload schema';
