-- 012_electoral_sweep.sql: Track voter turnout (barrido electoral) per supporter.

ALTER TABLE public.supporters
  ADD COLUMN IF NOT EXISTS voted boolean NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS voted_by_user_id bigint REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS voted_by_name text,
  ADD COLUMN IF NOT EXISTS voted_at timestamptz;

NOTIFY pgrst, 'reload schema';
