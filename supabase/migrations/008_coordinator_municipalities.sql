-- 008_coordinator_municipalities.sql: Support assigning one or multiple municipalities to coordinators in departmental campaigns.

CREATE TABLE IF NOT EXISTS coordinator_municipalities (
  coordinator_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  municipality_id BIGINT NOT NULL REFERENCES municipalities(id) ON DELETE CASCADE,
  PRIMARY KEY (coordinator_id, municipality_id)
);

INSERT INTO coordinator_municipalities (coordinator_id, municipality_id)
SELECT id, municipality_id
FROM users
WHERE role = 'coordinator' AND municipality_id IS NOT NULL
ON CONFLICT DO NOTHING;

ALTER TABLE public.coordinator_municipalities ENABLE ROW LEVEL SECURITY;
