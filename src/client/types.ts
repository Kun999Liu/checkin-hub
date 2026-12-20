import type { CheckinConfig } from '../shared/checkin'

export type SiteMode = 'checkin' | 'login' | 'bookmark' | 'account'
export type SiteAdapter = 'sub2api' | 'agentrouter' | 'http' | 'none'
export type SiteStatus = 'idle' | 'running' | 'success' | 'already' | 'failed' | 'needs_auth' | 'needs_action'
export type TodayStatus = Exclude<SiteStatus, 'idle'> | null

export interface Site {
  id: string
  name: string
  url: string
  mode: SiteMode
  adapter: SiteAdapter
  checkinConfig: CheckinConfig | null
  enabled: boolean
  autoEnabled: boolean
  credentialConfigured: boolean
  credentialKind: 'bearer' | 'cookie' | 'password' | null
  hasRefreshToken: boolean
  balanceSupported: boolean
  credentialExpiresAt: string | null
  balance: Balance | null
  lastCheckinBalance: Balance | null
  userId: string | null
  status: SiteStatus
  lastRunAt: string | null
  lastSuccessAt: string | null
  lastMessage: string | null
  todayStatus: TodayStatus
}

export interface Balance {
  siteId: string
  status: 'success' | 'needs_auth' | 'needs_action' | 'failed'
  message: string
  value: number | null
  currency: 'USD' | 'quota' | null
  checkedAt: string
  lastSuccess?: {
    value: number
    currency: 'USD' | 'quota'
    checkedAt: string
  } | null
}

export interface Run {
  id: string
  siteId: string
  siteName: string
  trigger: 'manual' | 'scheduled'
  status: string
  message: string
  startedAt: string
  finishedAt: string | null
  day: string
  balanceBefore?: Balance | null
}

export interface Settings {
  autoEnabled: boolean
  timeZone: 'Asia/Shanghai'
  dailyHour: number
}

export interface Dashboard {
  ownerId: string
  sites: Site[]
  runs: Run[]
  runHistory: { hasMore: boolean }
  settings: Settings
}

export interface RunHistoryPage {
  runs: Run[]
  hasMore: boolean
}

export interface Session {
  authenticated: boolean
  configured: boolean
  user: SessionUser | null
}

export interface SessionUser {
  id: string
  username: string
  role: 'admin' | 'member'
}

export interface ManagedUser extends SessionUser {
  disabled: boolean
  createdAt: string
}

export interface CheckinResult {
  siteId: string
  status: string
  message: string
  balanceBefore?: Balance | null
}

export interface CheckinResponse {
  results: CheckinResult[]
  note?: string
}

export interface SiteInput {
  name: string
  url: string
  mode: SiteMode
  checkinConfig?: CheckinConfig | null
}
