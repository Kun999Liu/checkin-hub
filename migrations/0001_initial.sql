CREATE TABLE sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('checkin', 'login', 'bookmark')),
  adapter TEXT NOT NULL CHECK (adapter IN ('sub2api', 'agentrouter', 'none')),
  enabled INTEGER NOT NULL DEFAULT 1,
  auto_enabled INTEGER NOT NULL DEFAULT 0,
  credential TEXT,
  credential_kind TEXT,
  has_refresh_token INTEGER NOT NULL DEFAULT 0,
  user_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  site_name TEXT NOT NULL,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  message TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  day TEXT NOT NULL
);
CREATE INDEX runs_site_day ON runs(site_id, day, started_at DESC);
CREATE INDEX runs_recent ON runs(started_at DESC);

CREATE TABLE execution_locks (
  site_id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  auto_enabled INTEGER NOT NULL DEFAULT 0,
  daily_hour INTEGER NOT NULL DEFAULT 9
);
INSERT INTO settings(id) VALUES (1);

CREATE TABLE auth_attempts (
  id TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

INSERT INTO sites(id, name, url, mode, adapter, created_at) VALUES
('xingchi', '星驰 API', 'https://xingchiapi.com', 'checkin', 'sub2api', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
('omniai', 'OmniAI', 'https://sub.omniai.cc', 'checkin', 'sub2api', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
('casa', '大肥鱼', 'https://apikey.casa', 'checkin', 'sub2api', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
('agentrouter', 'AgentRouter', 'https://agentrouter.org', 'login', 'agentrouter', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
('openminds', 'OpenMinds', 'https://openminds.one', 'bookmark', 'none', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
('nofx', 'NOFX', 'https://nofxone.com', 'bookmark', 'none', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
