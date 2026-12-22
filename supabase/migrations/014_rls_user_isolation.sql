-- 014_rls_user_isolation.sql: Strict Row Level Security (RLS) so each user can only view and edit their own data.
-- Fully idempotent: safe to run multiple times on existing or fresh Supabase databases.

-- 1. Link application users to Supabase Auth (auth.users) for direct JWT/PostgREST access.
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS auth_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS users_auth_user_idx
  ON public.users (auth_user_id);

-- 2. SECURITY DEFINER helper functions (fixed empty search_path + cached (select auth.uid())).
CREATE OR REPLACE FUNCTION public.current_app_user_id()
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.id
  FROM public.users u
  WHERE u.auth_user_id = (select auth.uid())
    AND u.blocked = false
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_app_campaign_id()
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT u.campaign_id
  FROM public.users u
  WHERE u.auth_user_id = (select auth.uid())
    AND u.blocked = false
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.current_app_user_id() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.current_app_campaign_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_app_user_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_app_campaign_id() TO authenticated, service_role;

-- 3. Enable Row Level Security on ALL 13 public tables.
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.municipalities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.localities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leader_localities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coordinator_municipalities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supporters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.polling_stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.witness_assignments ENABLE ROW LEVEL SECURITY;

-- 4. Revoke all default privileges from PUBLIC, anon, and authenticated on every table.
REVOKE ALL ON TABLE
  public.campaigns,
  public.municipalities,
  public.localities,
  public.users,
  public.sessions,
  public.leader_localities,
  public.api_config,
  public.api_usage_logs,
  public.coordinator_municipalities,
  public.supporters,
  public.audit_logs,
  public.polling_stations,
  public.witness_assignments
FROM PUBLIC, anon, authenticated;

-- 5. Least-privilege grants for authenticated users (ZERO grants on sessions & api_config).
-- Never expose password_hash or allow self-escalation of role, campaign_id, blocked, goal_target, or password_hash.
GRANT SELECT (
  id, display_name, username, role, blocked, must_change_password,
  municipality_id, coordinator_id, campaign_id, document_number,
  phone, goal_target, created_at, auth_user_id
) ON public.users TO authenticated;
GRANT UPDATE (display_name, phone, document_number) ON public.users TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.supporters TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.leader_localities TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.coordinator_municipalities TO authenticated;
GRANT SELECT, UPDATE (attendance_status, attendance_updated_by_name, attendance_updated_at) ON public.witness_assignments TO authenticated;
GRANT SELECT, INSERT ON public.api_usage_logs TO authenticated;
GRANT SELECT, INSERT ON public.audit_logs TO authenticated;
GRANT SELECT ON public.campaigns, public.municipalities, public.localities, public.polling_stations TO authenticated;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;

-- 6. Strict per-user RLS policies (TO authenticated).
-- sessions and api_config intentionally have ZERO policies for anon/authenticated (service_role only).

-- users: each user can only view and edit their own non-blocked profile row.
DROP POLICY IF EXISTS users_select_own ON public.users;
CREATE POLICY users_select_own
  ON public.users
  FOR SELECT
  TO authenticated
  USING (auth_user_id = (select auth.uid()) AND blocked = false);

DROP POLICY IF EXISTS users_update_own ON public.users;
CREATE POLICY users_update_own
  ON public.users
  FOR UPDATE
  TO authenticated
  USING (auth_user_id = (select auth.uid()) AND blocked = false)
  WITH CHECK (auth_user_id = (select auth.uid()) AND blocked = false);

-- supporters: own campaign + registered by me (or assigned to me as leader for SELECT/UPDATE; DELETE strictly creator).
DROP POLICY IF EXISTS supporters_select_own ON public.supporters;
CREATE POLICY supporters_select_own
  ON public.supporters
  FOR SELECT
  TO authenticated
  USING (
    campaign_id = public.current_app_campaign_id()
    AND (
      registered_by_user_id = public.current_app_user_id()
      OR assigned_leader_id = public.current_app_user_id()
    )
  );

DROP POLICY IF EXISTS supporters_insert_own ON public.supporters;
CREATE POLICY supporters_insert_own
  ON public.supporters
  FOR INSERT
  TO authenticated
  WITH CHECK (
    campaign_id = public.current_app_campaign_id()
    AND registered_by_user_id = public.current_app_user_id()
  );

DROP POLICY IF EXISTS supporters_update_own ON public.supporters;
CREATE POLICY supporters_update_own
  ON public.supporters
  FOR UPDATE
  TO authenticated
  USING (
    campaign_id = public.current_app_campaign_id()
    AND (
      registered_by_user_id = public.current_app_user_id()
      OR assigned_leader_id = public.current_app_user_id()
    )
  )
  WITH CHECK (
    campaign_id = public.current_app_campaign_id()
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
  );

-- leader_localities: strictly own leader assignments.
DROP POLICY IF EXISTS leader_localities_select_own ON public.leader_localities;
CREATE POLICY leader_localities_select_own
  ON public.leader_localities
  FOR SELECT
  TO authenticated
  USING (leader_id = public.current_app_user_id());

DROP POLICY IF EXISTS leader_localities_insert_own ON public.leader_localities;
CREATE POLICY leader_localities_insert_own
  ON public.leader_localities
  FOR INSERT
  TO authenticated
  WITH CHECK (leader_id = public.current_app_user_id());

DROP POLICY IF EXISTS leader_localities_delete_own ON public.leader_localities;
CREATE POLICY leader_localities_delete_own
  ON public.leader_localities
  FOR DELETE
  TO authenticated
  USING (leader_id = public.current_app_user_id());

-- coordinator_municipalities: strictly own coordinator assignments.
DROP POLICY IF EXISTS coordinator_municipalities_select_own ON public.coordinator_municipalities;
CREATE POLICY coordinator_municipalities_select_own
  ON public.coordinator_municipalities
  FOR SELECT
  TO authenticated
  USING (coordinator_id = public.current_app_user_id());

DROP POLICY IF EXISTS coordinator_municipalities_insert_own ON public.coordinator_municipalities;
CREATE POLICY coordinator_municipalities_insert_own
  ON public.coordinator_municipalities
  FOR INSERT
  TO authenticated
  WITH CHECK (coordinator_id = public.current_app_user_id());

DROP POLICY IF EXISTS coordinator_municipalities_delete_own ON public.coordinator_municipalities;
CREATE POLICY coordinator_municipalities_delete_own
  ON public.coordinator_municipalities
  FOR DELETE
  TO authenticated
  USING (coordinator_id = public.current_app_user_id());

-- witness_assignments: strictly own witness row within own campaign.
DROP POLICY IF EXISTS witness_assignments_select_own ON public.witness_assignments;
CREATE POLICY witness_assignments_select_own
  ON public.witness_assignments
  FOR SELECT
  TO authenticated
  USING (
    witness_user_id = public.current_app_user_id()
    AND campaign_id = public.current_app_campaign_id()
  );

DROP POLICY IF EXISTS witness_assignments_update_own ON public.witness_assignments;
CREATE POLICY witness_assignments_update_own
  ON public.witness_assignments
  FOR UPDATE
  TO authenticated
  USING (
    witness_user_id = public.current_app_user_id()
    AND campaign_id = public.current_app_campaign_id()
  )
  WITH CHECK (
    witness_user_id = public.current_app_user_id()
    AND campaign_id = public.current_app_campaign_id()
  );

-- api_usage_logs: append-only own usage logs.
DROP POLICY IF EXISTS api_usage_logs_select_own ON public.api_usage_logs;
CREATE POLICY api_usage_logs_select_own
  ON public.api_usage_logs
  FOR SELECT
  TO authenticated
  USING (user_id = public.current_app_user_id());

DROP POLICY IF EXISTS api_usage_logs_insert_own ON public.api_usage_logs;
CREATE POLICY api_usage_logs_insert_own
  ON public.api_usage_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (user_id = public.current_app_user_id());

-- audit_logs: append-only own audit entries within own campaign.
DROP POLICY IF EXISTS audit_logs_select_own ON public.audit_logs;
CREATE POLICY audit_logs_select_own
  ON public.audit_logs
  FOR SELECT
  TO authenticated
  USING (
    actor_user_id = public.current_app_user_id()
    AND (campaign_id IS NULL OR campaign_id = public.current_app_campaign_id())
  );

DROP POLICY IF EXISTS audit_logs_insert_own ON public.audit_logs;
CREATE POLICY audit_logs_insert_own
  ON public.audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    actor_user_id = public.current_app_user_id()
    AND (campaign_id IS NULL OR campaign_id = public.current_app_campaign_id())
  );

-- campaigns: read-only access to the user's own campaign.
DROP POLICY IF EXISTS campaigns_select_own ON public.campaigns;
CREATE POLICY campaigns_select_own
  ON public.campaigns
  FOR SELECT
  TO authenticated
  USING (id = public.current_app_campaign_id());

-- polling_stations: read-only access to stations belonging to the user's own campaign.
DROP POLICY IF EXISTS polling_stations_select_own ON public.polling_stations;
CREATE POLICY polling_stations_select_own
  ON public.polling_stations
  FOR SELECT
  TO authenticated
  USING (campaign_id = public.current_app_campaign_id());

-- municipalities: read-only access to municipalities linked to the user or their campaign stations.
DROP POLICY IF EXISTS municipalities_select_own ON public.municipalities;
CREATE POLICY municipalities_select_own
  ON public.municipalities
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = public.current_app_user_id()
        AND u.municipality_id = municipalities.id
    )
    OR EXISTS (
      SELECT 1
      FROM public.coordinator_municipalities cm
      WHERE cm.coordinator_id = public.current_app_user_id()
        AND cm.municipality_id = municipalities.id
    )
    OR EXISTS (
      SELECT 1
      FROM public.polling_stations ps
      WHERE ps.campaign_id = public.current_app_campaign_id()
        AND ps.municipality_id = municipalities.id
    )
  );

-- localities: read-only access to localities linked to the user or their campaign municipalities.
DROP POLICY IF EXISTS localities_select_own ON public.localities;
CREATE POLICY localities_select_own
  ON public.localities
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.leader_localities ll
      WHERE ll.leader_id = public.current_app_user_id()
        AND ll.locality_id = localities.id
    )
    OR EXISTS (
      SELECT 1
      FROM public.coordinator_municipalities cm
      WHERE cm.coordinator_id = public.current_app_user_id()
        AND cm.municipality_id = localities.municipality_id
    )
    OR EXISTS (
      SELECT 1
      FROM public.polling_stations ps
      WHERE ps.campaign_id = public.current_app_campaign_id()
        AND ps.municipality_id = localities.municipality_id
    )
  );

NOTIFY pgrst, 'reload schema';
