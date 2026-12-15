CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  disabled INTEGER NOT NULL DEFAULT 0,
  session_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

INSERT INTO users(id, username, role, created_at)
VALUES ('owner', 'admin', 'admin', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE user_settings (
  owner_id TEXT PRIMARY KEY REFERENCES users(id),
  auto_enabled INTEGER NOT NULL DEFAULT 0,
  daily_hour INTEGER NOT NULL DEFAULT 9 CHECK (daily_hour BETWEEN 0 AND 23)
);

INSERT INTO user_settings(owner_id, auto_enabled, daily_hour)
SELECT 'owner', auto_enabled, daily_hour FROM settings WHERE id = 1;

ALTER TABLE sites ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE runs ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'owner';

CREATE INDEX sites_owner_created ON sites(owner_id, created_at);
CREATE INDEX runs_owner_recent ON runs(owner_id, started_at DESC);
CREATE INDEX runs_owner_site_day ON runs(owner_id, site_id, day, started_at DESC);
