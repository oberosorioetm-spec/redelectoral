-- 019_security_audit_hardening.sql: Append-only immutable audit_logs, ON DELETE SET NULL retention,
-- privilege revocation, SECURITY DEFINER hardening, and conditional Storage RLS policies.
-- Fully idempotent and non-destructive: safe to run multiple times on existing or fresh Supabase databases.

-- 1. Preserve audit_logs when a campaign is deleted (change FK from ON DELETE CASCADE to ON DELETE SET NULL).
DO $$
DECLARE
  fk_name text;
BEGIN
  SELECT c.conname INTO fk_name
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(c.conkey)
  WHERE n.nspname = 'public'
    AND t.relname = 'audit_logs'
    AND c.contype = 'f'
    AND a.attname = 'campaign_id'
    AND c.confdeltype <> 'n'
  LIMIT 1;

  IF fk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.audit_logs DROP CONSTRAINT %I', fk_name);
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT audit_logs_campaign_id_fkey
      FOREIGN KEY (campaign_id) REFERENCES public.campaigns(id) ON DELETE SET NULL;
  END IF;
END $$;

-- 2. Enforce database-level append-only immutability on public.audit_logs (blocks UPDATE and DELETE).
--    Only allows the pure FK ON DELETE SET NULL transition for actor_user_id or campaign_id.
CREATE OR REPLACE FUNCTION public.prevent_audit_log_tampering()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'audit_logs is append-only: DELETE is forbidden'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (
      (
        OLD.actor_user_id IS NOT NULL
        AND NEW.actor_user_id IS NULL
        AND NEW.campaign_id IS NOT DISTINCT FROM OLD.campaign_id
      )
      OR (
        OLD.campaign_id IS NOT NULL
        AND NEW.campaign_id IS NULL
        AND NEW.actor_user_id IS NOT DISTINCT FROM OLD.actor_user_id
      )
    )
    AND NEW.id IS NOT DISTINCT FROM OLD.id
    AND NEW.actor_name IS NOT DISTINCT FROM OLD.actor_name
    AND NEW.actor_role IS NOT DISTINCT FROM OLD.actor_role
    AND NEW.action IS NOT DISTINCT FROM OLD.action
    AND NEW.entity_type IS NOT DISTINCT FROM OLD.entity_type
    AND NEW.entity_id IS NOT DISTINCT FROM OLD.entity_id
    AND NEW.summary IS NOT DISTINCT FROM OLD.summary
    AND NEW.details IS NOT DISTINCT FROM OLD.details
    AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'audit_logs is append-only: UPDATE is forbidden'
      USING ERRCODE = '42501';
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS audit_logs_immutable_guard ON public.audit_logs;
CREATE TRIGGER audit_logs_immutable_guard
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_tampering();

-- 3. Revoke UPDATE and DELETE on immutable log tables from ALL roles including service_role.
REVOKE UPDATE, DELETE ON TABLE public.audit_logs, public.api_usage_logs
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.audit_logs TO service_role;

-- 4. Re-affirm strict EXECUTE revocations on privileged / trigger functions.
REVOKE ALL ON FUNCTION public.prevent_audit_log_tampering() FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF to_regprocedure('public.current_app_user_id()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.current_app_user_id() FROM PUBLIC, anon;
  END IF;
  IF to_regprocedure('public.current_app_campaign_id()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.current_app_campaign_id() FROM PUBLIC, anon;
  END IF;
  IF to_regprocedure('public.current_app_user_role()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.current_app_user_role() FROM PUBLIC, anon;
  END IF;
  IF to_regprocedure('public.replace_leader_localities(bigint,bigint[])') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.replace_leader_localities(bigint, bigint[]) FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

-- 5. Conditional Supabase Storage RLS policies (no-op if storage.objects is absent or restricted).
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

    DROP POLICY IF EXISTS storage_authenticated_own_folder ON storage.objects;
    CREATE POLICY storage_authenticated_own_folder
      ON storage.objects
      FOR ALL
      TO authenticated
      USING ((storage.foldername(name))[1] = (select auth.uid())::text)
      WITH CHECK ((storage.foldername(name))[1] = (select auth.uid())::text);
  END IF;
EXCEPTION
  WHEN undefined_table OR insufficient_privilege THEN
    RAISE NOTICE 'Skipping storage.objects policy setup (table absent or insufficient privilege).';
END $$;

NOTIFY pgrst, 'reload schema';
