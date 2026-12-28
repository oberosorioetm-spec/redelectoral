-- 015_zero_trust_mfa_sessions.sql: Zero Trust MFA (RFC 6238 TOTP) and hardened session metadata.
-- Fully idempotent: safe to run multiple times on existing or fresh Supabase databases.

-- 1. MFA columns on public.users (service_role only — NEVER granted to anon/authenticated).
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS mfa_secret_enc text,
  ADD COLUMN IF NOT EXISTS mfa_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mfa_recovery_hashes text,
  ADD COLUMN IF NOT EXISTS mfa_last_step bigint;

-- 2. Zero Trust session binding & step-up re-authentication columns on public.sessions.
ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS last_seen_at bigint,
  ADD COLUMN IF NOT EXISTS reauth_at bigint,
  ADD COLUMN IF NOT EXISTS ua_hash text,
  ADD COLUMN IF NOT EXISTS ip_prefix text,
  ADD COLUMN IF NOT EXISTS mfa_verified boolean NOT NULL DEFAULT false;

-- 3. Re-affirm least privilege: ensure mfa_secret_enc and mfa_recovery_hashes are NOT readable by anon/authenticated.
REVOKE SELECT (mfa_secret_enc, mfa_recovery_hashes, mfa_last_step) ON public.users FROM PUBLIC, anon, authenticated;
REVOKE UPDATE (mfa_secret_enc, mfa_enabled, mfa_recovery_hashes, mfa_last_step) ON public.users FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.sessions FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.users, public.sessions TO service_role;

-- 4. Optional Supabase Storage protection template (enable if buckets are added in the future):
--    CREATE POLICY "storage_deny_anon" ON storage.objects FOR ALL TO anon USING (false);
--    CREATE POLICY "storage_own_folder" ON storage.objects FOR ALL TO authenticated
--      USING (bucket_id = 'campaign-private' AND (storage.foldername(name))[1] = auth.uid()::text)
--      WITH CHECK (bucket_id = 'campaign-private' AND (storage.foldername(name))[1] = auth.uid()::text);

NOTIFY pgrst, 'reload schema';
