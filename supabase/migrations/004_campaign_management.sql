ALTER TABLE public.campaigns
  DROP CONSTRAINT IF EXISTS campaigns_id_check;

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'suspended'));
