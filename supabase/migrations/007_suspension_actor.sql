-- 007_suspension_actor.sql: Track who suspended a user account or campaign so suspended logins can inform the user clearly.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS blocked_by_name TEXT,
  ADD COLUMN IF NOT EXISTS blocked_by_role TEXT,
  ADD COLUMN IF NOT EXISTS blocked_by_username TEXT;

ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS suspended_by_name TEXT,
  ADD COLUMN IF NOT EXISTS suspended_by_role TEXT;
