ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS document_number text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS goal_target integer NOT NULL DEFAULT 0;
