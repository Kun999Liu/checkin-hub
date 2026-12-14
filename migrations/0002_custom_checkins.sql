CREATE TABLE sites_next (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('checkin', 'login', 'bookmark')),
  adapter TEXT NOT NULL CHECK (adapter IN ('sub2api', 'agentrouter', 'http', 'none')),
  checkin_config TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  auto_enabled INTEGER NOT NULL DEFAULT 0,
  credential TEXT,
  credential_kind TEXT,
  has_refresh_token INTEGER NOT NULL DEFAULT 0,
  user_id TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO sites_next (
  id, name, url, mode, adapter, enabled, auto_enabled, credential,
  credential_kind, has_refresh_token, user_id, created_at
)
SELECT id, name, url, mode, adapter, enabled, auto_enabled, credential,
  credential_kind, has_refresh_token, user_id, created_at
FROM sites ORDER BY rowid;

DROP TABLE sites;
ALTER TABLE sites_next RENAME TO sites;
