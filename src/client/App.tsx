import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCheck,
  ChevronRight,
  CircleHelp,
  Clock3,
  ExternalLink,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  LoaderCircle,
  LogOut,
  Plus,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from 'lucide-react'
import { ApiError, api } from './api'
import { AccountModal, UserManagement } from './accounts'
import {
  ConfirmModal,
  CredentialsModal,
  EmptyState,
  formatDateLong,
  RunRow,
  SiteCard,
  SiteEditorModal,
  siteProtocolLabel,
  isCheckinSite,
} from './components'
import type { CheckinResult, Dashboard, Session, Site, SiteInput } from './types'

type Section = 'overview' | 'history' | 'automation' | 'users'
type SiteFilter = 'all' | 'checkin' | 'account' | 'bookmark'
type DialogState =
  | { type: 'site'; site: Site | null }
  | { type: 'credentials'; site: Site }
  | { type: 'delete'; site: Site }
  | { type: 'account' }
  | null

const navItems: { id: Section; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'overview', label: '网站总览', icon: LayoutDashboard },
  { id: 'history', label: '签到记录', icon: ListChecks },
  { id: 'automation', label: '自动任务', icon: CalendarClock },
  { id: 'users', label: '用户管理', icon: Users },
]

const filterItems: { id: SiteFilter; label: string }[] = [
  { id: 'all', label: '全部网站' },
  { id: 'checkin', label: '签到站点' },
  { id: 'account', label: '余额账户' },
  { id: 'bookmark', label: '书签' },
]

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请稍后重试。'
}

function isUnauthorized(error: unknown) {
  return error instanceof ApiError && (error.status === 401 || error.code === 'ACCOUNT_CHANGED')
}

function LoginPage({
  session,
  sessionError,
  busy,
  onLogin,
  onRetry,
}: {
  session: Session | null
  sessionError: string
  busy: boolean
  onLogin: (username: string, password: string) => Promise<void>
  onRetry: () => void
}) {
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!username.trim() || !password) {
      setError('请输入用户名和密码。')
      return
    }
    setError('')
    try {
      await onLogin(username.trim(), password)
      setPassword('')
    } catch (loginError) {
      setError(errorMessage(loginError))
    }
  }

  return (
    <main className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark"><CheckCheck size={24} strokeWidth={2.3} /></span>
          <span>签到台</span>
        </div>
        <div className="login-illustration" aria-hidden="true">
          <span className="illustration-orbit orbit-one" />
          <span className="illustration-orbit orbit-two" />
          <span className="illustration-core"><ShieldCheck size={34} /></span>
          <span className="illustration-spark spark-one"><Sparkles size={15} /></span>
          <span className="illustration-spark spark-two"><CheckCheck size={15} /></span>
        </div>
        <h1>让每日签到<br />井然有序</h1>
        <p className="login-description">集中管理常用站点，查看签到进度，安排适合自己的自动任务。</p>
        {sessionError && (
          <div className="login-error" role="alert">
            <AlertTriangle size={16} />
            <span>{sessionError}</span>
            <button type="button" onClick={onRetry}>重试</button>
          </div>
        )}
        {!session?.configured ? (
          <div className="setup-notice">
            <KeyRound size={17} />
            <div>
              <strong>需要先配置管理员账户</strong>
              <p>请先在 Cloudflare 完成签到台配置。</p>
              <ol>
                <li>在 Worker 的机密设置中添加访问密码和加密密钥。</li>
                <li>按项目说明完成数据库迁移并重新部署。</li>
                <li>刷新本页，使用管理员用户名和密码登录。</li>
              </ol>
              <details>
                <summary>配置项名称</summary>
                <p><code>ADMIN_PASSWORD</code>、<code>SESSION_SECRET</code>、<code>ENCRYPTION_KEY</code></p>
              </details>
            </div>
          </div>
        ) : (
          <form className="login-form" onSubmit={submit}>
            <label htmlFor="login-username">用户名</label>
            <input id="login-username" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} minLength={3} maxLength={32} placeholder="输入用户名" autoFocus required disabled={busy} />
            <label htmlFor="access-password">密码</label>
            <input
              id="access-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              placeholder="输入登录密码"
              maxLength={1000}
              required
              disabled={busy}
            />
            <p className="login-account-help">管理员用户名为 admin。其他账户请联系管理员创建。</p>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button className="button button-primary login-submit" type="submit" disabled={busy}>
              {busy ? <LoaderCircle size={16} className="spin" /> : <span>进入签到台</span>}
              {!busy && <ArrowRight size={16} />}
            </button>
          </form>
        )}
        <div className="login-footnote"><ShieldCheck size={14} /> 每位用户拥有独立的网站与签到记录</div>
      </div>
      <div className="login-background-orb login-orb-a" />
      <div className="login-background-orb login-orb-b" />
    </main>
  )
}

function LoadingScreen() {
  return (
    <main className="loading-page" aria-live="polite">
      <span className="brand-mark"><CheckCheck size={23} /></span>
      <LoaderCircle size={23} className="spin loading-spinner" />
      <p>正在读取签到台…</p>
    </main>
  )
}

function MetricCard({
  label,
  value,
  detail,
  icon: Icon,
  tone,
}: {
  label: string
  value: number
  detail: string
  icon: typeof Activity
  tone: string
}) {
  return (
    <div className="metric-card">
      <span className={`metric-icon metric-${tone}`}><Icon size={18} /></span>
      <div className="metric-copy">
        <span>{label}</span>
        <strong>{value}</strong>
        <small>{detail}</small>
      </div>
    </div>
  )
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [sessionBusy, setSessionBusy] = useState(true)
  const [sessionError, setSessionError] = useState('')
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [dashboardBusy, setDashboardBusy] = useState(false)
  const [section, setSection] = useState<Section>('overview')
  const [filter, setFilter] = useState<SiteFilter>('all')
  const [search, setSearch] = useState('')
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [appError, setAppError] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeTone, setNoticeTone] = useState<'success' | 'attention'>('success')
  const [dialog, setDialog] = useState<DialogState>(null)
  const [hourDraft, setHourDraft] = useState(9)
  const pollingRef = useRef(false)
  const checkinRef = useRef(false)
  const workspaceGeneration = useRef(0)
  const activeUserId = useRef<string | null>(null)

  const resetWorkspace = useCallback(() => {
    workspaceGeneration.current += 1
    activeUserId.current = null
    api.setActiveUser(null)
    setDashboard(null)
    setDialog(null)
    setSection('overview')
    setFilter('all')
    setSearch('')
    setNotice('')
    setNoticeTone('success')
    setAppError('')
    setSessionError('')
    setHourDraft(9)
    setBusyAction(null)
    pollingRef.current = false
    checkinRef.current = false
  }, [])

  const expireSession = useCallback(() => {
    resetWorkspace()
    setSession((current) => ({ authenticated: false, configured: current?.configured ?? true, user: null }))
    setSessionError('登录已失效，请重新登录。')
    setDashboardBusy(false)
    setSessionBusy(false)
  }, [resetWorkspace])

  const refreshDashboard = useCallback(async (quiet = false) => {
    if (!activeUserId.current) return false
    if (pollingRef.current && quiet) return false
    const generation = workspaceGeneration.current
    pollingRef.current = true
    try {
      const next = await api.getDashboard()
      if (generation !== workspaceGeneration.current) return false
      if (next.ownerId !== activeUserId.current) {
        expireSession()
        return false
      }
      setDashboard(next)
      if (!quiet) setAppError('')
      return next
    } catch (error) {
      if (generation !== workspaceGeneration.current) return false
      if (isUnauthorized(error)) {
        expireSession()
      } else if (!quiet) {
        setAppError(errorMessage(error))
      }
      return false
    } finally {
      if (generation === workspaceGeneration.current) pollingRef.current = false
    }
  }, [expireSession])

  const loadSession = useCallback(async () => {
    resetWorkspace()
    const generation = workspaceGeneration.current
    setSessionBusy(true)
    try {
      const currentSession = await api.getSession()
      if (generation !== workspaceGeneration.current) return
      setSession(currentSession)
      if (currentSession.authenticated && currentSession.user) {
        activeUserId.current = currentSession.user.id
        api.setActiveUser(currentSession.user.id)
        setDashboardBusy(true)
        const next = await api.getDashboard()
        if (generation !== workspaceGeneration.current) return
        if (next.ownerId !== currentSession.user.id) {
          expireSession()
          return
        }
        setDashboard(next)
        setHourDraft(next.settings.dailyHour)
      } else {
        setDashboard(null)
      }
    } catch (error) {
      if (generation !== workspaceGeneration.current) return
      if (isUnauthorized(error)) {
        expireSession()
      } else {
        setSessionError(errorMessage(error))
      }
    } finally {
      if (generation === workspaceGeneration.current) {
        setDashboardBusy(false)
        setSessionBusy(false)
      }
    }
  }, [expireSession, resetWorkspace])

  useEffect(() => {
    void loadSession()
  }, [loadSession])

  useEffect(() => {
    if (dashboard) setHourDraft(dashboard.settings.dailyHour)
  }, [dashboard?.settings.dailyHour])

  useEffect(() => {
    if (!session?.authenticated) return
    const hasRunningSite = dashboard?.sites.some((site) => site.status === 'running') ?? false
    const interval = hasRunningSite || busyAction?.startsWith('checkin') ? 2000 : 30000
    const timer = window.setInterval(() => {
      void refreshDashboard(true)
    }, interval)
    return () => window.clearInterval(timer)
  }, [session?.authenticated, dashboard?.sites, busyAction, refreshDashboard])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 7000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const sites = dashboard?.sites ?? []
  const visibleSites = useMemo(() => {
    const normalizedSearch = search.trim().toLocaleLowerCase()
    return sites.filter((site) => {
      const matchesFilter = filter === 'all'
        || (filter === 'checkin' && isCheckinSite(site))
        || (filter === 'account' && site.mode === 'account')
        || (filter === 'bookmark' && site.mode === 'bookmark')
      const matchesSearch = !normalizedSearch
        || site.name.toLocaleLowerCase().includes(normalizedSearch)
        || site.url.toLocaleLowerCase().includes(normalizedSearch)
      return matchesFilter && matchesSearch
    })
  }, [sites, filter, search])

  const completedToday = sites.filter((site) => isCheckinSite(site) && (site.todayStatus === 'success' || site.todayStatus === 'already')).length
  const needsAttention = sites.filter((site) => site.enabled && site.mode !== 'bookmark'
    && (!site.credentialConfigured || (site.adapter === 'agentrouter' && site.credentialKind !== 'password')
      || (site.credentialExpiresAt && Date.parse(site.credentialExpiresAt) <= Date.now() && !site.hasRefreshToken)
      || (site.balance && site.balance.status !== 'success')
      || (isCheckinSite(site) && ['failed', 'needs_auth', 'needs_action'].includes(site.todayStatus ?? '')))).length
  const automaticCount = sites.filter((site) => site.enabled && site.autoEnabled && site.credentialConfigured && isCheckinSite(site)
    && (site.adapter !== 'agentrouter' || site.credentialKind === 'password')).length
  const enabledCheckinCount = sites.filter((site) => site.enabled && isCheckinSite(site)).length
  const canRefreshBalances = sites.some((site) => site.enabled && site.balanceSupported && site.credentialConfigured)
  const runs = dashboard?.runs ?? []
  const actionBusy = busyAction !== null

  const handleError = useCallback((error: unknown) => {
    if (isUnauthorized(error)) {
      expireSession()
    } else {
      setAppError(errorMessage(error))
    }
  }, [expireSession])

  const handleUserSessionError = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.status === 403) {
      void loadSession()
    } else {
      handleError(error)
    }
  }, [handleError, loadSession])

  function showNotice(message: string, tone: 'success' | 'attention' = 'success') {
    setNoticeTone(tone)
    setNotice(message)
  }

  async function login(username: string, password: string) {
    resetWorkspace()
    const generation = workspaceGeneration.current
    setBusyAction('login')
    try {
      const nextSession = await api.login(username, password)
      if (generation !== workspaceGeneration.current) return
      activeUserId.current = nextSession.user?.id ?? null
      api.setActiveUser(activeUserId.current)
      setDashboardBusy(true)
      setSession({ ...nextSession, configured: true })
      const nextDashboard = await api.getDashboard()
      if (generation !== workspaceGeneration.current) return
      if (nextDashboard.ownerId !== nextSession.user?.id) {
        expireSession()
        return
      }
      setDashboard(nextDashboard)
      setHourDraft(nextDashboard.settings.dailyHour)
      showNotice('已安全登录。')
    } catch (error) {
      if (generation !== workspaceGeneration.current) return
      activeUserId.current = null
      api.setActiveUser(null)
      setSession((current) => ({ authenticated: false, configured: current?.configured ?? true, user: null }))
      setSessionError(errorMessage(error))
      throw error
    } finally {
      if (generation === workspaceGeneration.current) {
        setBusyAction(null)
        setDashboardBusy(false)
      }
    }
  }

  async function logout() {
    if (actionBusy) return
    const expectedUserId = activeUserId.current
    resetWorkspace()
    const generation = workspaceGeneration.current
    setSessionBusy(true)
    setBusyAction('logout')
    try {
      await api.logout(expectedUserId)
    } catch (error) {
      if (generation === workspaceGeneration.current) setSessionError(errorMessage(error))
    } finally {
      if (generation === workspaceGeneration.current) {
        setSession((current) => ({ authenticated: false, configured: current?.configured ?? true, user: null }))
        setBusyAction(null)
        setSessionBusy(false)
      }
    }
  }

  async function changePassword(currentPassword: string, newPassword: string) {
    if (actionBusy) return
    const generation = workspaceGeneration.current
    setBusyAction('account-password')
    try {
      const nextSession = await api.changePassword(currentPassword, newPassword)
      if (generation !== workspaceGeneration.current) return
      workspaceGeneration.current += 1
      pollingRef.current = false
      setBusyAction(null)
      setSession(nextSession)
      setDialog(null)
      showNotice('密码已修改。')
    } catch (error) {
      if (generation !== workspaceGeneration.current) return
      handleError(error)
      throw error
    } finally {
      if (generation === workspaceGeneration.current) setBusyAction(null)
    }
  }

  async function runCheckin(site?: Site) {
    if (actionBusy || checkinRef.current) return
    const generation = workspaceGeneration.current
    checkinRef.current = true
    setBusyAction(site ? `checkin:${site.id}` : 'checkin:all')
    setAppError('')
    try {
      const response = await api.checkin(site ? [site.id] : undefined)
      if (generation !== workspaceGeneration.current) return
      const messages = response.results.map((result: CheckinResult) => {
        const resultSite = sites.find((item) => item.id === result.siteId)
        return `${resultSite?.name ?? '站点'}：${result.message}`
      }).filter(Boolean)
      const noticeMessage = [...messages, ...(response.note ? [response.note] : [])].join('　') || '运行请求已处理，状态正在更新。'
      const allCompleted = response.results.length > 0 && response.results.every((result) => result.status === 'success' || result.status === 'already')
      showNotice(noticeMessage, allCompleted ? 'success' : 'attention')
      await refreshDashboard(true)
    } catch (error) {
      if (generation === workspaceGeneration.current) handleError(error)
    } finally {
      if (generation === workspaceGeneration.current) {
        checkinRef.current = false
        setBusyAction(null)
      }
    }
  }

  async function refreshBalances(site?: Site) {
    if (actionBusy) return
    const generation = workspaceGeneration.current
    setBusyAction(site ? `balance:${site.id}` : 'balance:all')
    setAppError('')
    try {
      const response = await api.refreshBalances(site ? [site.id] : undefined)
      if (generation !== workspaceGeneration.current) return
      const successful = response.results.filter((result) => result.status === 'success').length
      const details = response.results.filter((result) => result.status !== 'success').map((result) => `${sites.find((item) => item.id === result.siteId)?.name ?? '站点'}：${result.message}`)
      showNotice(response.results.length ? [`已更新 ${successful} 个站点的余额。`, ...details].join('　') : '暂无已配置凭据且支持余额查询的站点。', details.length || !response.results.length ? 'attention' : 'success')
      await refreshDashboard(true)
    } catch (error) {
      if (generation === workspaceGeneration.current) handleError(error)
    } finally {
      if (generation === workspaceGeneration.current) setBusyAction(null)
    }
  }

  async function saveSite(input: SiteInput) {
    if (actionBusy) return
    const generation = workspaceGeneration.current
    const editing = dialog?.type === 'site' ? dialog.site : null
    setBusyAction('site-save')
    setAppError('')
    try {
      const saved = editing ? await api.updateSite(editing.id, input) : await api.createSite(input)
      if (generation !== workspaceGeneration.current) return
      setDialog(null)
      showNotice(editing ? '网站信息已保存。' : '网站已添加。')
      const next = await refreshDashboard(true)
      if (generation !== workspaceGeneration.current) return
      const updatedSite = next && next.sites.find((item) => item.id === saved.id)
      if (updatedSite && updatedSite.mode !== 'bookmark' && !updatedSite.credentialConfigured) {
        setDialog({ type: 'credentials', site: updatedSite })
        showNotice('网站已保存，请继续配置登录凭据。')
      }
    } catch (error) {
      if (generation !== workspaceGeneration.current) return
      handleError(error)
      throw error
    } finally {
      if (generation === workspaceGeneration.current) setBusyAction(null)
    }
  }

  async function saveCredentials(site: Site, input: { kind: 'bearer' | 'cookie' | 'password'; value?: string; refreshToken?: string; userId?: string; username?: string; password?: string }) {
    if (actionBusy) return
    const generation = workspaceGeneration.current
    setBusyAction(`credentials:${site.id}`)
    setAppError('')
    try {
      await api.saveCredentials(site.id, input)
      if (generation !== workspaceGeneration.current) return
      setDialog(null)
      showNotice(`${site.name}的凭据已保存。`)
      if (site.balanceSupported) {
        try {
          const response = await api.refreshBalances([site.id])
          if (generation !== workspaceGeneration.current) return
          const result = response.results[0]
          if (result && result.status !== 'success') showNotice(`${site.name}的凭据已保存。余额查询提示：${result.message}`, 'attention')
        } catch (error) {
          if (generation !== workspaceGeneration.current) return
          if (isUnauthorized(error)) {
            handleError(error)
            return
          }
          showNotice(`${site.name}的凭据已保存，余额暂未更新，可稍后点击刷新。`, 'attention')
        }
      }
      await refreshDashboard(true)
    } catch (error) {
      if (generation !== workspaceGeneration.current) return
      handleError(error)
      throw error
    } finally {
      if (generation === workspaceGeneration.current) setBusyAction(null)
    }
  }

  async function clearCredentials(site: Site) {
    if (actionBusy) return
    const generation = workspaceGeneration.current
    setBusyAction(`credentials:${site.id}`)
    setAppError('')
    try {
      await api.clearCredentials(site.id)
      if (generation !== workspaceGeneration.current) return
      setDialog(null)
      showNotice(`${site.name}的凭据已清除。`)
      await refreshDashboard(true)
    } catch (error) {
      if (generation !== workspaceGeneration.current) return
      handleError(error)
      throw error
    } finally {
      if (generation === workspaceGeneration.current) setBusyAction(null)
    }
  }

  async function deleteSite(site: Site) {
    if (actionBusy) return
    const generation = workspaceGeneration.current
    setBusyAction(`delete:${site.id}`)
    setAppError('')
    try {
      await api.deleteSite(site.id)
      if (generation !== workspaceGeneration.current) return
      setDialog(null)
      showNotice(`${site.name}已删除。`)
      await refreshDashboard(true)
    } catch (error) {
      if (generation === workspaceGeneration.current) handleError(error)
    } finally {
      if (generation === workspaceGeneration.current) setBusyAction(null)
    }
  }

  async function updateSite(site: Site, values: Partial<Pick<Site, 'enabled' | 'autoEnabled'>>) {
    if (actionBusy) return
    const generation = workspaceGeneration.current
    setBusyAction(`site-update:${site.id}`)
    setAppError('')
    try {
      await api.updateSite(site.id, values)
      if (generation !== workspaceGeneration.current) return
      await refreshDashboard(true)
    } catch (error) {
      if (generation === workspaceGeneration.current) handleError(error)
    } finally {
      if (generation === workspaceGeneration.current) setBusyAction(null)
    }
  }

  async function updateSettings(values: { autoEnabled: boolean; dailyHour: number }) {
    if (actionBusy || !dashboard) return
    const generation = workspaceGeneration.current
    setBusyAction('settings')
    setAppError('')
    try {
      const settings = await api.updateSettings(values)
      if (generation !== workspaceGeneration.current) return
      setDashboard((current) => current ? { ...current, settings } : current)
      setHourDraft(settings.dailyHour)
      showNotice(settings.autoEnabled ? '自动任务已开启。' : '自动任务已暂停。')
      await refreshDashboard(true)
    } catch (error) {
      if (generation === workspaceGeneration.current) handleError(error)
    } finally {
      if (generation === workspaceGeneration.current) setBusyAction(null)
    }
  }

  function renderOverview() {
    const settings = dashboard!.settings
    return (
      <>
        <div className="metrics-grid">
          <MetricCard label="已添加网站" value={sites.length} detail={`${sites.filter((site) => site.mode === 'bookmark').length} 个书签`} icon={LayoutDashboard} tone="blue" />
          <MetricCard label="今日已完成" value={completedToday} detail="签到成功或已完成" icon={CheckCheck} tone="green" />
          <MetricCard label="需要关注" value={needsAttention} detail="检查凭据与运行结果" icon={AlertTriangle} tone="amber" />
          <MetricCard label="自动任务" value={automaticCount} detail="已选择自动运行的站点" icon={CalendarClock} tone="violet" />
        </div>

        <section className="daily-panel">
          <div className="daily-panel-copy">
            <span className="daily-panel-icon"><Sparkles size={18} /></span>
            <div>
              <strong>{formatDateLong(new Date().toISOString())}</strong>
              <p>{enabledCheckinCount ? `今天有 ${enabledCheckinCount} 个启用的签到站点。` : '添加支持的站点并配置凭据后，即可开始签到。'} {settings.autoEnabled ? '自动任务已开启。' : '自动任务当前已暂停。'}</p>
            </div>
          </div>
          <button
            type="button"
            className="button button-primary"
            onClick={() => void runCheckin()}
            disabled={actionBusy || enabledCheckinCount === 0}
          >
            {busyAction?.startsWith('checkin') ? <LoaderCircle size={16} className="spin" /> : <Play size={15} fill="currentColor" />}
            运行全部签到
          </button>
        </section>

        <section className="section-block" aria-labelledby="sites-heading">
          <div className="section-heading-row">
            <div>
              <h2 id="sites-heading">网站</h2>
            </div>
          </div>

          <div className="site-toolbar">
            <div className="filter-tabs" role="tablist" aria-label="筛选网站">
              {filterItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === item.id}
                  className={filter === item.id ? 'filter-tab active' : 'filter-tab'}
                  onClick={() => setFilter(item.id)}
                >
                  {item.label}
                  {item.id === 'all' && <span>{sites.length}</span>}
                </button>
              ))}
            </div>
            <label className="search-field">
              <Search size={16} aria-hidden="true" />
              <span className="sr-only">搜索网站名称或网址</span>
              <input type="search" placeholder="搜索网站" value={search} onChange={(event) => setSearch(event.target.value)} />
              {search && <button type="button" aria-label="清空搜索" onClick={() => setSearch('')}><X size={14} /></button>}
            </label>
          </div>

          {visibleSites.length > 0 ? (
            <div className="site-grid">
              {visibleSites.map((site) => (
                <SiteCard
                  key={site.id}
                  site={site}
                  busy={actionBusy}
                  running={site.enabled && (busyAction === 'checkin:all' || busyAction === `checkin:${site.id}`)}
                  refreshingBalance={site.enabled && (busyAction === 'balance:all' || busyAction === `balance:${site.id}`)}
                  onCheckin={(selected) => void runCheckin(selected)}
                  onRefreshBalance={(selected) => void refreshBalances(selected)}
                  onEdit={(selected) => setDialog({ type: 'site', site: selected })}
                  onCredentials={(selected) => setDialog({ type: 'credentials', site: selected })}
                  onDelete={(selected) => setDialog({ type: 'delete', site: selected })}
                  onToggleEnabled={(selected) => void updateSite(selected, { enabled: !selected.enabled })}
                />
              ))}
            </div>
          ) : sites.length === 0 ? (
            <EmptyState
              icon={<GlobePlaceholder />}
              title="从第一个站点开始"
              body="添加常用签到网站，配置凭据后即可查看运行情况。你也可以把其他网址作为书签收纳在这里。"
              action={<button type="button" className="button button-primary" onClick={() => setDialog({ type: 'site', site: null })}><Plus size={16} /> 添加网站</button>}
            />
          ) : (
            <EmptyState icon={<Search size={22} />} title="没有找到匹配的网站" body="试试其他名称或网址，或者切换网站筛选条件。" />
          )}
        </section>

        {runs.length > 0 && (
          <section className="section-block recent-activity">
            <div className="section-heading-row">
              <div><h2>最近运行</h2></div>
              <button type="button" className="text-action view-all-action" onClick={() => setSection('history')}>查看全部 <ChevronRight size={15} /></button>
            </div>
            <div className="recent-run-list">{runs.slice(0, 3).map((run) => <RunRow key={run.id} run={run} />)}</div>
          </section>
        )}
      </>
    )
  }

  function renderHistory() {
    return (
      <section className="section-block page-section">
        {runs.length > 0 ? (
          <div className="history-list">
            {runs.map((run) => <RunRow key={run.id} run={run} />)}
          </div>
        ) : (
          <EmptyState icon={<Clock3 size={23} />} title="还没有签到记录" body="手动运行一次签到，或开启自动任务。运行结果会显示在这里。" action={<button type="button" className="button button-outline" onClick={() => setSection('overview')}>前往网站总览 <ArrowRight size={15} /></button>} />
        )}
      </section>
    )
  }

  function renderAutomation() {
    const settings = dashboard!.settings
    const automatableSites = sites.filter(isCheckinSite)
    return (
      <div className="automation-page">
        <section className="automation-hero">
          <div className="automation-copy">
            <span className="automation-icon"><CalendarClock size={21} /></span>
            <h2>每天按时处理<br className="desktop-break" />签到任务</h2>
            <p>选择需要自动运行的站点和开始时间。签到结果会记录在运行历史中。</p>
          </div>
          <div className="automation-control-card">
            <div className="automation-toggle-row">
              <div>
                <strong>自动任务</strong>
                <p>{settings.autoEnabled ? '调度已开启' : '调度已暂停'}</p>
              </div>
              <button
                type="button"
                className={`switch switch-large ${settings.autoEnabled ? 'switch-on' : ''}`}
                role="switch"
                aria-checked={settings.autoEnabled}
                aria-label="自动任务总开关"
                disabled={actionBusy}
                onClick={() => void updateSettings({ autoEnabled: !settings.autoEnabled, dailyHour: settings.dailyHour })}
              ><span /></button>
            </div>
            <div className="hour-setting">
              <label htmlFor="daily-hour">每日运行时间 <span>北京时间</span></label>
              <div className="hour-select-wrap">
                <Clock3 size={16} />
                <select id="daily-hour" value={hourDraft} onChange={(event) => setHourDraft(Number(event.target.value))} disabled={actionBusy}>
                  {Array.from({ length: 24 }, (_, hour) => (
                    <option key={hour} value={hour}>{String(hour).padStart(2, '0')}:00</option>
                  ))}
                </select>
              </div>
              <p>调度器每小时检查，在所选时间到达后运行。失败后间隔至少一小时重试，每天最多三次。登录失效或需要验证时，请先处理凭据或原站提示。</p>
              <button
                type="button"
                className="button button-outline button-small save-hour-button"
                disabled={actionBusy || hourDraft === settings.dailyHour}
                onClick={() => void updateSettings({ autoEnabled: settings.autoEnabled, dailyHour: hourDraft })}
              >保存时间</button>
            </div>
            <div className="automation-footnote"><ShieldCheck size={14} /> 仅会运行下方已启用且配置凭据的站点。</div>
          </div>
        </section>

        <section className="section-block automation-sites-section">
          <div className="section-heading-row">
            <div><h2>选择自动签到站点</h2></div>
            <span className="selection-count">{automaticCount} 个已选择</span>
          </div>
          {automatableSites.length > 0 ? (
            <div className="automation-site-list">
              {automatableSites.map((site) => {
                const needsPassword = site.adapter === 'agentrouter' && site.credentialKind !== 'password'
                const unavailable = !site.enabled || !site.credentialConfigured || needsPassword
                return (
                  <div className={`automation-site-row ${unavailable ? 'automation-site-unavailable' : ''}`} key={site.id}>
                    <div className="automation-site-mark">{site.name.slice(0, 1).toUpperCase()}</div>
                    <div className="automation-site-copy">
                      <strong>{site.name}</strong>
                      <span>{site.mode === 'login' ? '登录奖励' : '每日签到'} · {siteProtocolLabel(site)}</span>
                    </div>
                    <div className="automation-site-status">
                      {unavailable ? <span className="inline-warning">{!site.enabled ? '站点已停用' : needsPassword ? '请配置账户密码' : '请先配置凭据'}</span> : <span className="inline-ready"><CheckCheck size={13} /> 可自动运行</span>}
                    </div>
                    <button
                      type="button"
                      className={`switch ${site.autoEnabled ? 'switch-on' : ''}`}
                      role="switch"
                      aria-checked={site.autoEnabled}
                      aria-label={`${site.name}自动任务`}
                      disabled={actionBusy || unavailable}
                      onClick={() => void updateSite(site, { autoEnabled: !site.autoEnabled })}
                    ><span /></button>
                  </div>
                )
              })}
            </div>
          ) : (
            <EmptyState icon={<CalendarClock size={23} />} title="还没有可运行的站点" body="添加支持的签到站点并配置凭据后，就能在这里安排自动任务。" action={<button type="button" className="button button-outline" onClick={() => setSection('overview')}>添加签到站点 <ArrowRight size={15} /></button>} />
          )}
        </section>

        <div className="automation-note"><CircleHelp size={16} /><p>AgentRouter 通过账户密码重新登录，并以站点返回的奖励状态确认结果。OAuth 或验证码等交互式登录请打开站点完成。</p><a href="https://agentrouter.org" target="_blank" rel="noopener noreferrer" aria-label="打开 AgentRouter"><ExternalLink size={14} /></a></div>
      </div>
    )
  }

  if (sessionBusy || dashboardBusy) return <LoadingScreen />
  if (!session?.authenticated || !session.user) {
    return <LoginPage session={session} sessionError={sessionError} busy={busyAction === 'login'} onLogin={login} onRetry={() => void loadSession()} />
  }
  if (!dashboard) {
    return (
      <main className="login-page">
        <div className="retry-card">
          <span className="error-icon"><AlertTriangle size={22} /></span>
          <h1>无法读取签到数据</h1>
          <p>{appError || '请确认服务正在运行，然后重试。'}</p>
          <button type="button" className="button button-primary" onClick={() => void refreshDashboard(false)} disabled={actionBusy}><Activity size={16} /> 重新加载</button>
          <button type="button" className="text-action retry-logout" onClick={() => void logout()}>退出登录</button>
        </div>
      </main>
    )
  }

  const navigation = navItems.filter((item) => item.id !== 'users' || session.user!.role === 'admin')
  const title = section === 'overview' ? '网站总览' : section === 'history' ? '签到记录' : section === 'users' ? '用户管理' : '自动任务'
  const subtitle = section === 'overview'
    ? '管理你的常用站点与每日签到。'
    : section === 'history'
      ? '按时间查看站点运行结果。'
      : section === 'users'
        ? '创建会员账户并管理登录权限。'
        : '设置每天的自动签到时间与站点。'

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <span className="brand-mark"><CheckCheck size={21} strokeWidth={2.4} /></span>
          <span className="brand-name">签到台</span>
          <span className="brand-tag">HUB</span>
        </div>
        <div className="sidebar-label">工作空间</div>
        <nav className="primary-nav" aria-label="主导航">
          {navigation.map((item) => {
            const Icon = item.icon
            return (
              <button key={item.id} type="button" className={`nav-link ${section === item.id ? 'nav-link-active' : ''}`} onClick={() => setSection(item.id)} aria-current={section === item.id ? 'page' : undefined}>
                <Icon size={18} strokeWidth={section === item.id ? 2.2 : 1.8} />
                <span>{item.label}</span>
                {item.id === 'history' && runs.length > 0 && <span className="nav-count">{runs.length > 99 ? '99+' : runs.length}</span>}
              </button>
            )
          })}
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-tip">
          <span><ShieldCheck size={16} /></span>
          <strong>保持掌控</strong>
          <p>网站、凭据和自动任务保存在你的账户空间。</p>
        </div>
        <div className="sidebar-user">
          <button type="button" className="account-identity" onClick={() => setDialog({ type: 'account' })} disabled={actionBusy} aria-label="账户设置">
            <span className="user-avatar">{session.user.username.slice(0, 1).toUpperCase()}</span>
            <span className="user-copy"><strong>{session.user.username}</strong><span>{session.user.role === 'admin' ? '管理员' : '会员'} · 账户设置</span></span>
          </button>
          <button type="button" className="icon-button logout-button" onClick={() => void logout()} disabled={actionBusy} aria-label="退出登录" title="退出登录"><LogOut size={16} /></button>
        </div>
      </aside>

      <div className="mobile-topbar">
        <span className="brand-mark"><CheckCheck size={20} /></span>
        <strong>签到台</strong>
        <button type="button" className="mobile-account-button" onClick={() => setDialog({ type: 'account' })} disabled={actionBusy} aria-label="账户设置"><KeyRound size={15} /><span>{session.user.username}</span></button>
        <button type="button" className="icon-button mobile-logout" onClick={() => void logout()} disabled={actionBusy} aria-label="退出登录"><LogOut size={16} /></button>
      </div>

      <main className="main-content">
        <header className="page-header">
          <div>
            <div className="breadcrumb"><span>工作空间</span><ChevronRight size={13} /><strong>{title}</strong></div>
            <h1>{title}</h1>
            <p>{subtitle}</p>
          </div>
          {section === 'overview' && (
            <div className="overview-header-actions">
              <button type="button" className="button button-outline header-balance" onClick={() => void refreshBalances()} disabled={actionBusy || !canRefreshBalances}>
                <RefreshCw size={15} className={busyAction?.startsWith('balance:') ? 'spin' : undefined} />刷新余额
              </button>
              <button type="button" className="button button-primary header-add" onClick={() => setDialog({ type: 'site', site: null })} disabled={actionBusy}><Plus size={16} /> 添加网站</button>
            </div>
          )}
        </header>

        {appError && (
          <div className="app-alert" role="alert">
            <AlertTriangle size={16} />
            <span>{appError}</span>
            <button type="button" className="icon-button" aria-label="关闭提示" onClick={() => setAppError('')}><X size={15} /></button>
          </div>
        )}
        {notice && (
          <div className={`notice-banner ${noticeTone === 'attention' ? 'notice-attention' : ''}`} role="status" aria-live="polite">
            {noticeTone === 'attention' ? <AlertTriangle size={16} /> : <CheckCheck size={16} />}
            <span>{notice}</span>
            <button type="button" className="icon-button" aria-label="关闭提示" onClick={() => setNotice('')}><X size={15} /></button>
          </div>
        )}

        <div className="content-body">
          {section === 'overview' && renderOverview()}
          {section === 'history' && renderHistory()}
          {section === 'automation' && renderAutomation()}
          {section === 'users' && session.user.role === 'admin' && <UserManagement key={session.user.id} onSessionError={handleUserSessionError} />}
        </div>
        <footer className="page-footer"><span>签到台</span><span>·</span><span>所有时间均为北京时间</span></footer>
      </main>

      <nav className={`mobile-nav ${session.user.role === 'admin' ? 'mobile-nav-admin' : ''}`} aria-label="主导航">
        {navigation.map((item) => {
          const Icon = item.icon
          return <button key={item.id} type="button" className={section === item.id ? 'mobile-nav-active' : ''} onClick={() => setSection(item.id)} aria-current={section === item.id ? 'page' : undefined}><Icon size={19} /><span>{item.label}</span></button>
        })}
      </nav>

      {dialog?.type === 'account' && <AccountModal user={session.user} busy={busyAction === 'account-password'} onClose={() => setDialog(null)} onSave={changePassword} />}

      {dialog?.type === 'site' && (
        <SiteEditorModal
          key={dialog.site?.id ?? 'new-site'}
          site={dialog.site}
          busy={busyAction === 'site-save'}
          onClose={() => setDialog(null)}
          onSave={saveSite}
        />
      )}
      {dialog?.type === 'credentials' && (
        <CredentialsModal
          key={dialog.site.id}
          site={dialog.site}
          busy={busyAction === `credentials:${dialog.site.id}`}
          onClose={() => setDialog(null)}
          onSave={(input) => saveCredentials(dialog.site, input)}
          onClear={() => clearCredentials(dialog.site)}
        />
      )}
      {dialog?.type === 'delete' && (
        <ConfirmModal
          title={`删除「${dialog.site.name}」？`}
          message="此站点及其保存的凭据会被移除。"
          busy={busyAction === `delete:${dialog.site.id}`}
          error={appError}
          onClose={() => setDialog(null)}
          onConfirm={() => void deleteSite(dialog.site)}
        />
      )}
    </div>
  )
}

function GlobePlaceholder() {
  return <span className="empty-globe"><Activity size={22} /><span /></span>
}

export default App
