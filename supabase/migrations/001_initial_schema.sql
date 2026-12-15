CREATE TABLE IF NOT EXISTS public.campaigns (
  id integer PRIMARY KEY CHECK (id = 1),
  name text NOT NULL,
  scope_type text NOT NULL CHECK (scope_type IN ('department', 'municipality')),
  department text NOT NULL,
  municipality text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.municipalities (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS municipalities_name_lower_uidx
  ON public.municipalities (lower(name));

CREATE TABLE IF NOT EXISTS public.localities (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  municipality_id bigint NOT NULL REFERENCES public.municipalities(id) ON DELETE CASCADE,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('barrio', 'vereda')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS localities_muni_name_lower_uidx
  ON public.localities (municipality_id, lower(name));

CREATE TABLE IF NOT EXISTS public.users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  display_name text NOT NULL,
  username text NOT NULL,
  role text NOT NULL CHECK (role IN ('global_admin', 'candidate', 'chief', 'coordinator', 'leader', 'witness')),
  password_hash text NOT NULL,
  blocked boolean NOT NULL DEFAULT false,
  must_change_password boolean NOT NULL DEFAULT false,
  municipality_id bigint REFERENCES public.municipalities(id) ON DELETE SET NULL,
  coordinator_id bigint REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_uidx
  ON public.users (lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS one_candidate
  ON public.users (role) WHERE role = 'candidate';
CREATE UNIQUE INDEX IF NOT EXISTS one_chief
  ON public.users (role) WHERE role = 'chief';
CREATE INDEX IF NOT EXISTS users_municipality_idx
  ON public.users (municipality_id);
CREATE INDEX IF NOT EXISTS users_coordinator_idx
  ON public.users (coordinator_id);

CREATE TABLE IF NOT EXISTS public.sessions (
  token_hash text PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  csrf_token text NOT NULL,
  expires_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx
  ON public.sessions (user_id);

CREATE TABLE IF NOT EXISTS public.leader_localities (
  leader_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  locality_id bigint NOT NULL REFERENCES public.localities(id) ON DELETE CASCADE,
  PRIMARY KEY (leader_id, locality_id)
);
CREATE INDEX IF NOT EXISTS leader_localities_locality_idx
  ON public.leader_localities (locality_id);

ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.municipalities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.localities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leader_localities ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.replace_leader_localities(
  p_leader_id bigint,
  p_locality_ids bigint[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.leader_localities WHERE leader_id = p_leader_id;
  IF p_locality_ids IS NOT NULL AND array_length(p_locality_ids, 1) > 0 THEN
    INSERT INTO public.leader_localities (leader_id, locality_id)
    SELECT p_leader_id, unnest(p_locality_ids)
    ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_leader_localities(bigint, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_leader_localities(bigint, bigint[]) TO service_role;
