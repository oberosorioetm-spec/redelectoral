-- 013_stations_and_witnesses.sql: Polling stations/tables per municipality and witness assignments/attendance.

CREATE TABLE IF NOT EXISTS public.polling_stations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id bigint NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  municipality_id bigint NOT NULL REFERENCES public.municipalities(id) ON DELETE CASCADE,
  name text NOT NULL,
  tables_count integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, municipality_id, name)
);

CREATE TABLE IF NOT EXISTS public.witness_assignments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id bigint NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  witness_user_id bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  station_id bigint REFERENCES public.polling_stations(id) ON DELETE SET NULL,
  municipality_id bigint REFERENCES public.municipalities(id) ON DELETE SET NULL,
  polling_place text NOT NULL,
  polling_table text NOT NULL,
  attendance_status text NOT NULL DEFAULT 'pending' CHECK (attendance_status IN ('pending', 'attended', 'absent')),
  attendance_updated_by_name text,
  attendance_updated_at timestamptz,
  active boolean NOT NULL DEFAULT TRUE,
  assigned_at timestamptz NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, witness_user_id)
);

ALTER TABLE public.polling_stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.witness_assignments ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.polling_stations,
  public.witness_assignments
TO service_role;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

NOTIFY pgrst, 'reload schema';
