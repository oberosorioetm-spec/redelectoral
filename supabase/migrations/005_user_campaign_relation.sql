ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS campaign_id bigint REFERENCES public.campaigns(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS users_campaign_idx
  ON public.users (campaign_id);

DROP INDEX IF EXISTS public.one_candidate;
DROP INDEX IF EXISTS public.one_chief;

CREATE UNIQUE INDEX IF NOT EXISTS one_candidate_per_campaign
  ON public.users (campaign_id, role)
  WHERE role = 'candidate' AND campaign_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS one_chief_per_campaign
  ON public.users (campaign_id, role)
  WHERE role = 'chief' AND campaign_id IS NOT NULL;
