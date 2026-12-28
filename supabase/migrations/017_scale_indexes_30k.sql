-- 017_scale_indexes_30k.sql: Composite indexes to sustain 30,000+ concurrent users on Supabase Postgres.
-- Fully idempotent and non-destructive: safe to run multiple times without altering data.

CREATE INDEX IF NOT EXISTS supporters_campaign_leader_idx
  ON public.supporters (campaign_id, assigned_leader_id);

CREATE INDEX IF NOT EXISTS supporters_campaign_registered_idx
  ON public.supporters (campaign_id, registered_by_user_id);

CREATE INDEX IF NOT EXISTS supporters_campaign_doc_lower_idx
  ON public.supporters (campaign_id, lower(document_number));

CREATE INDEX IF NOT EXISTS supporters_witness_scope_idx
  ON public.supporters (campaign_id, status, municipality_id);

CREATE INDEX IF NOT EXISTS users_campaign_role_idx
  ON public.users (campaign_id, role);

CREATE INDEX IF NOT EXISTS audit_logs_campaign_id_desc_idx
  ON public.audit_logs (campaign_id, id DESC);

CREATE INDEX IF NOT EXISTS sessions_expires_at_idx
  ON public.sessions (expires_at);

CREATE INDEX IF NOT EXISTS polling_stations_campaign_idx
  ON public.polling_stations (campaign_id);

CREATE INDEX IF NOT EXISTS witness_assignments_campaign_idx
  ON public.witness_assignments (campaign_id);

CREATE INDEX IF NOT EXISTS witness_assignments_user_idx
  ON public.witness_assignments (witness_user_id);

NOTIFY pgrst, 'reload schema';
