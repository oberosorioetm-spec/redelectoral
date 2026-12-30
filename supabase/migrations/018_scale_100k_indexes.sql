-- Idempotent covering indexes for 100k+ concurrent users & keyset pagination.
-- Safe to run repeatedly on Supabase Postgres (zero destructive changes).

CREATE INDEX IF NOT EXISTS idx_supporters_campaign_id_desc
  ON public.supporters (campaign_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_supporters_campaign_leader_id_desc
  ON public.supporters (campaign_id, assigned_leader_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_supporters_campaign_status_id_desc
  ON public.supporters (campaign_id, status, id DESC);

CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
  ON public.sessions (expires_at);

CREATE INDEX IF NOT EXISTS idx_audit_logs_campaign_id_desc
  ON public.audit_logs (campaign_id, id DESC);
