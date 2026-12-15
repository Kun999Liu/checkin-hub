export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ADMIN_PASSWORD: string;
  SESSION_SECRET: string;
  ENCRYPTION_KEY: string;
}

export type UserRole = 'admin' | 'member';

export interface UserRow {
  id: string;
  username: string;
  password_hash: string | null;
  role: UserRole;
  disabled: number;
  session_version: number;
  created_at: string;
}

export interface PublicUser {
  id: string;
  username: string;
  role: UserRole;
}

export type Status = 'idle' | 'running' | 'success' | 'already' | 'failed' | 'needs_auth' | 'needs_action';
export type Mode = 'checkin' | 'login' | 'bookmark';
export type Adapter = 'sub2api' | 'agentrouter' | 'http' | 'none';

export interface SiteRow {
  id: string;
  owner_id?: string;
  name: string;
  url: string;
  mode: Mode;
  adapter: Adapter;
  checkin_config?: string | null;
  enabled: number;
  auto_enabled: number;
  credential: string | null;
  credential_kind: 'bearer' | 'cookie' | 'password' | null;
  has_refresh_token: number;
  user_id: string | null;
  created_at: string;
}

export interface Credential {
  kind: 'bearer' | 'cookie' | 'password';
  value: string;
  refreshToken?: string;
  userId?: string;
  username?: string;
  password?: string;
}

export interface RunRow {
  id: string;
  owner_id?: string;
  site_id: string;
  site_name: string;
  trigger: 'manual' | 'scheduled';
  status: Status;
  message: string;
  started_at: string;
  finished_at: string | null;
  day: string;
}

export interface CheckinResult {
  status: Exclude<Status, 'idle' | 'running'>;
  message: string;
  credential?: Credential;
}

export type Requester = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
