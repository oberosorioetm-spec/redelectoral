CREATE TABLE IF NOT EXISTS public.api_config (
  id integer PRIMARY KEY CHECK (id = 1),
  base_url text NOT NULL,
  http_method text NOT NULL DEFAULT 'GET' CHECK (http_method IN ('GET', 'POST')),
  doc_param text NOT NULL DEFAULT 'documento',
  auth_type text NOT NULL DEFAULT 'none' CHECK (auth_type IN ('none', 'bearer', 'header')),
  auth_header text,
  auth_token text,
  timeout_ms integer NOT NULL DEFAULT 6000 CHECK (timeout_ms BETWEEN 1000 AND 15000),
  last_test_status text,
  last_test_at timestamptz,
  last_test_http_code integer,
  last_test_message text,
  last_test_response text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.api_usage_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  success boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS api_usage_logs_user_idx
  ON public.api_usage_logs (user_id);

ALTER TABLE public.api_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_usage_logs ENABLE ROW LEVEL SECURITY;
