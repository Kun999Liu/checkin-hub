import type { Balance, CheckinResponse, Dashboard, ManagedUser, RunHistoryPage, Session, Settings, Site, SiteInput } from './types'

export class ApiError extends Error {
  status: number
  code?: string

  constructor(message: string, status: number, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

let activeUserId: string | null = null

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const hasBody = init.body !== undefined
  const response = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(activeUserId && path !== '/api/session' ? { 'X-Checkin-User': activeUserId } : {}),
      ...init.headers,
    },
  })
  const text = await response.text()
  let value: unknown

  if (text) {
    try {
      value = JSON.parse(text)
    } catch {
      value = text
    }
  }

  if (!response.ok) {
    const message = typeof value === 'object' && value !== null && 'error' in value && typeof value.error === 'string'
      ? value.error
      : `请求失败（${response.status}）`
    const code = typeof value === 'object' && value !== null && 'code' in value && typeof value.code === 'string' ? value.code : undefined
    throw new ApiError(message, response.status, code)
  }

  return value as T
}

export const api = {
  setActiveUser: (id: string | null) => { activeUserId = id },
  getSession: () => request<Session>('/api/session'),
  login: (username: string, password: string) => request<Session>('/api/session', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  }),
  logout: (expectedUserId?: string | null) => request<unknown>('/api/session', {
    method: 'DELETE',
    ...(expectedUserId ? { headers: { 'X-Checkin-User': expectedUserId } } : {}),
  }),
  getDashboard: () => request<Dashboard>('/api/dashboard'),
  getRunHistoryPage: (beforeRunId?: string, limit = 100) => {
    const query = new URLSearchParams({ limit: String(limit) })
    if (beforeRunId) query.set('beforeRunId', beforeRunId)
    return request<RunHistoryPage>(`/api/runs?${query.toString()}`)
  },
  createSite: (input: SiteInput) => request<{ id: string }>('/api/sites', {
    method: 'POST',
    body: JSON.stringify(input),
  }),
  updateSite: (id: string, input: Partial<SiteInput & Pick<Site, 'enabled' | 'autoEnabled'>>) => request<{ id: string }>(`/api/sites/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  }),
  deleteSite: (id: string) => request<unknown>(`/api/sites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  saveCredentials: (id: string, input: { kind: 'bearer' | 'cookie' | 'password'; value?: string; refreshToken?: string; userId?: string; username?: string; password?: string }) => request<Site>(`/api/sites/${encodeURIComponent(id)}/credentials`, {
    method: 'PUT',
    body: JSON.stringify(input),
  }),
  clearCredentials: (id: string) => request<unknown>(`/api/sites/${encodeURIComponent(id)}/credentials`, { method: 'DELETE' }),
  checkin: (siteIds?: string[]) => request<CheckinResponse>('/api/checkin', {
    method: 'POST',
    body: JSON.stringify(siteIds ? { siteIds } : {}),
  }),
  refreshBalances: (siteIds?: string[]) => request<{ results: Balance[] }>('/api/balances', {
    method: 'POST',
    body: JSON.stringify(siteIds ? { siteIds } : {}),
  }),
  inspectModels: (baseUrl: string, apiKey: string) => request<{ models: { id: string }[] }>('/api/models/inspect', {
    method: 'POST',
    body: JSON.stringify({ baseUrl, apiKey }),
  }),
  updateSettings: (input: Pick<Settings, 'autoEnabled' | 'dailyHour'>) => request<Settings>('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(input),
  }),
  getUsers: () => request<{ users: ManagedUser[] }>('/api/users'),
  createUser: (input: { username: string; password: string }) => request<{ id: string }>('/api/users', {
    method: 'POST',
    body: JSON.stringify(input),
  }),
  updateUser: (id: string, input: { disabled?: boolean; password?: string }) => request<{ id: string }>(`/api/users/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  }),
  changePassword: (currentPassword: string, newPassword: string) => request<Session>('/api/account/password', {
    method: 'PUT',
    body: JSON.stringify({ currentPassword, newPassword }),
  }),
}
