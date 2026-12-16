-- 010_election_date.sql: Store each campaign's unique election date and who last updated it.

ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS election_date TEXT,
  ADD COLUMN IF NOT EXISTS election_date_updated_by_name TEXT,
  ADD COLUMN IF NOT EXISTS election_date_updated_by_role TEXT,
  ADD COLUMN IF NOT EXISTS election_date_updated_at TEXT;
