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
export type Mode = 'checkin' | 'login' | 'bookmark' | 'account';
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
  credential_expires_at?: string | null;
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
  balance_before_value?: number | null;
  balance_before_currency?: 'USD' | 'quota' | null;
  balance_before_checked_at?: string | null;
}

export interface CheckinResult {
  status: Exclude<Status, 'idle' | 'running'>;
  message: string;
  credential?: Credential;
}

export interface BalanceResult {
  status: 'success' | 'needs_auth' | 'needs_action' | 'failed';
  message: string;
  value?: number;
  currency?: 'USD' | 'quota';
  credential?: Credential;
}

export interface BalanceRow {
  site_id: string;
  owner_id: string;
  value: number | null;
  currency: 'USD' | 'quota' | null;
  status: BalanceResult['status'];
  message: string;
  checked_at: string;
}

export interface BalanceLastSuccess {
  value: number;
  currency: 'USD' | 'quota';
  checkedAt: string;
}

export interface BalanceSnapshot {
  siteId: string;
  value: number | null;
  currency: 'USD' | 'quota' | null;
  status: BalanceResult['status'];
  message: string;
  checkedAt: string;
  lastSuccess?: BalanceLastSuccess | null;
}

export type Requester = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
