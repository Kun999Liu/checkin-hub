CREATE TABLE sites_next (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT 'owner',
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('checkin', 'login', 'bookmark', 'account')),
  adapter TEXT NOT NULL CHECK (adapter IN ('sub2api', 'agentrouter', 'http', 'none')),
  checkin_config TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  auto_enabled INTEGER NOT NULL DEFAULT 0,
  credential TEXT,
  credential_kind TEXT,
  credential_expires_at TEXT,
  has_refresh_token INTEGER NOT NULL DEFAULT 0,
  user_id TEXT,
  created_at TEXT NOT NULL
);

INSERT INTO sites_next (
  id, owner_id, name, url, mode, adapter, checkin_config, enabled, auto_enabled,
  credential, credential_kind, has_refresh_token, user_id, created_at
)
SELECT id, owner_id, name, url, mode, adapter, checkin_config, enabled, auto_enabled,
  credential, credential_kind, has_refresh_token, user_id, created_at
FROM sites ORDER BY rowid;

DROP TABLE sites;
ALTER TABLE sites_next RENAME TO sites;
CREATE INDEX sites_owner_created ON sites(owner_id, created_at);

CREATE TABLE site_balances (
  site_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  value REAL,
  currency TEXT CHECK (currency IS NULL OR currency IN ('USD', 'quota')),
  status TEXT NOT NULL CHECK (status IN ('success', 'needs_auth', 'needs_action', 'failed')),
  message TEXT NOT NULL,
  checked_at TEXT NOT NULL
);
CREATE INDEX site_balances_owner ON site_balances(owner_id);
