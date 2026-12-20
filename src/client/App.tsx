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
  Cpu,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  LoaderCircle,
  LogOut,
  Plus,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Users,
  Wallet,
  X,
} from 'lucide-react'
import { ApiError, api } from './api'
import { AccountModal, UserManagement } from './accounts'
import { HistoryPanel } from './HistoryPanel'
import { ModelCheckModal } from './ModelCheckModal'
import { canRefreshBalance, getBalanceSummary, intersectSitesById, isSiteComplete, needsSiteAttention, reconcileRunningBatchResults, requiresInteractiveVerification, requiresPasswordLogin } from './site-state'
import {
  ConfirmModal,
  CheckinBeforeBalance,
  CredentialsModal,
  EmptyState,
  formatBalanceValue,
  formatDateLong,
  RunRow,
  SiteCard,
  SiteEditorModal,
  StatusPill,
  siteProtocolLabel,
  isCheckinSite,
} from './components'
import type { CheckinResult, Dashboard, Session, Site, SiteInput } from './types'

type Section = 'overview' | 'history' | 'automation' | 'users'
type SiteFilter = 'all' | 'checkin' | 'account' | 'bookmark' | 'attention' | 'completed'
type BatchScope = 'all' | 'filtered' | 'selected' | 'single'
const batchScopeLabels: Record<BatchScope, string> = { all: '全局待签到', filtered: '当前列表', selected: '已选网站', single: '单站点' }
const balanceScopeLabels: Record<BatchScope, string> = { ...batchScopeLabels, all: '全部网站' }
type BatchRun = {
  siteIds: string[]
  results: CheckinResult[]
  previousRunAt: Record<string, string | null>
  awaitingResponse: boolean
  scope: BatchScope
}
type DialogState =
  | { type: 'site'; site: Site | null }
  | { type: 'credentials'; site: Site }
  | { type: 'delete'; site: Site }
  | { type: 'bulk-toggle'; enabled: boolean; siteIds: string[] }
  | { type: 'model-check' }
  | { type: 'account' }
  | null

const navItems: { id: Section; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'overview', label: '网站总览', icon: LayoutDashboard },
  { id: 'history', label: '签到记录', icon: ListChecks },
  { id: 'automation', label: '自动任务', icon: CalendarClock },
  { id: 'users', label: '用户管理', icon: Users },
]

const balancePrivacyKey = 'checkin-hub.hide-balances'

function readBalancePrivacy() {
  try {
    return typeof window !== 'undefined' && window.sessionStorage.getItem(balancePrivacyKey) === 'true'
  } catch {
    return false
  }
}

const filterItems: { id: SiteFilter; label: string }[] = [
  { id: 'all', label: '全部网站' },
  { id: 'checkin', label: '签到站点' },
  { id: 'attention', label: '需处理' },
  { id: 'completed', label: '已完成' },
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
  onClick,
}: {
  label: string
  value: number | string
  detail: string
  icon: typeof Activity
  tone: string
  onClick: () => void
}) {
  return (
    <button type="button" className={`metric-card metric-card--${tone}${typeof value === 'string' ? ' metric-card--summary' : ''}`} onClick={onClick}>
      <span className={`metric-icon metric-${tone}`}><Icon size={18} /></span>
      <span className="metric-copy">
        <span>{label}</span>
        <strong>{value}</strong>
        <small>{detail}</small>
      </span>
      <ChevronRight size={16} className="metric-arrow" aria-hidden="true" />
    </button>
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
  const [hideBalances, setHideBalances] = useState(readBalancePrivacy)
  const [siteSort, setSiteSort] = useState('default')
  const [selectedSiteIds, setSelectedSiteIds] = useState<string[]>([])
  const [batchRun, setBatchRun] = useState<BatchRun | null>(null)
  const [batchPanelOpen, setBatchPanelOpen] = useState(false)
  const [syncFailed, setSyncFailed] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [refreshingSiteIds, setRefreshingSiteIds] = useState<string[]>([])
  const [appError, setAppError] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeTone, setNoticeTone] = useState<'success' | 'attention'>('success')
  const [dialog, setDialog] = useState<DialogState>(null)
  const [hourDraft, setHourDraft] = useState(9)
  const pollingRef = useRef(false)
  const dashboardRequest = useRef(0)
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
    setSiteSort('default')
    setSelectedSiteIds([])
    setBatchRun(null)
    setBatchPanelOpen(false)
    setSyncFailed(false)
    setNotice('')
    setNoticeTone('success')
    setAppError('')
    setSessionError('')
    setHourDraft(9)
    setBusyAction(null)
    setRefreshingSiteIds([])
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
    const requestId = ++dashboardRequest.current
    pollingRef.current = true
    try {
      const next = await api.getDashboard()
      if (generation !== workspaceGeneration.current || requestId !== dashboardRequest.current) return false
      if (next.ownerId !== activeUserId.current) {
        expireSession()
        return false
      }
      setDashboard(next)
      setBatchRun((current) => current?.results.some((result) => result.status === 'running')
        ? { ...current, results: reconcileRunningBatchResults(current.results, next.sites, current.previousRunAt, current.awaitingResponse) }
        : current)
      setSyncFailed(false)
      if (!quiet) setAppError('')
      return next
    } catch (error) {
      if (generation !== workspaceGeneration.current || requestId !== dashboardRequest.current) return false
      if (isUnauthorized(error)) {
        expireSession()
      } else {
        setSyncFailed(true)
        if (!quiet) setAppError(errorMessage(error))
      }
      return false
    } finally {
      if (generation === workspaceGeneration.current && requestId === dashboardRequest.current) pollingRef.current = false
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
    const availableIds = new Set(dashboard?.sites.map((site) => site.id) ?? [])
    setSelectedSiteIds((current) => {
      const next = current.filter((id) => availableIds.has(id))
      return next.length === current.length ? current : next
    })
  }, [dashboard?.sites])

  useEffect(() => {
    if (!session?.authenticated) return
    const hasRunningSite = dashboard?.sites.some((site) => site.status === 'running') ?? false
    const interval = hasRunningSite || busyAction?.startsWith('checkin') ? 2000 : 30000
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshDashboard(true)
    }, interval)
    const onVisible = () => { if (document.visibilityState === 'visible') void refreshDashboard(true) }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [session?.authenticated, dashboard?.sites, busyAction, refreshDashboard])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 7000)
    return () => window.clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    try {
      window.sessionStorage.setItem(balancePrivacyKey, String(hideBalances))
    } catch {
      return
    }
  }, [hideBalances])

  const sites = dashboard?.sites ?? []
  const visibleSites = useMemo(() => {
    const normalizedSearch = search.trim().toLocaleLowerCase()
    return sites.filter((site) => {
      const matchesFilter = filter === 'all'
        || (filter === 'checkin' && isCheckinSite(site))
        || (filter === 'account' && site.mode === 'account')
        || (filter === 'bookmark' && site.mode === 'bookmark')
        || (filter === 'attention' && needsSiteAttention(site))
        || (filter === 'completed' && site.enabled && isSiteComplete(site))
      const matchesSearch = !normalizedSearch
        || site.name.toLocaleLowerCase().includes(normalizedSearch)
        || site.url.toLocaleLowerCase().includes(normalizedSearch)
      return matchesFilter && matchesSearch
    }).sort((left, right) => {
      if (siteSort === 'name') return left.name.localeCompare(right.name, 'zh-CN')
      if (siteSort === 'attention') return Number(needsSiteAttention(right)) - Number(needsSiteAttention(left)) || Number(right.enabled) - Number(left.enabled)
      return 0
    })
  }, [sites, filter, search, siteSort])

  const completedToday = sites.filter((site) => site.enabled && isSiteComplete(site)).length
  const needsAttention = sites.filter((site) => needsSiteAttention(site)).length
  const automaticCount = sites.filter((site) => site.enabled && site.autoEnabled && site.credentialConfigured && isCheckinSite(site)
    && (!requiresPasswordLogin(site) || site.credentialKind === 'password') && !requiresInteractiveVerification(site)).length
  const blockedAutomationCount = sites.filter((site) => site.enabled && site.autoEnabled && isCheckinSite(site)
    && requiresInteractiveVerification(site)).length
  const enabledCheckinCount = sites.filter((site) => site.enabled && isCheckinSite(site)).length
  const balanceSummary = getBalanceSummary(sites)
  const balanceSites = sites.filter(canRefreshBalance)
  const runs = dashboard?.runs ?? []
  const actionBusy = busyAction !== null
  const readySites = sites.filter((site) => site.enabled && isCheckinSite(site) && site.credentialConfigured && site.status !== 'running'
    && (!requiresPasswordLogin(site) || site.credentialKind === 'password') && !requiresInteractiveVerification(site))
  const pendingSites = readySites.filter((site) => !isSiteComplete(site))
  const retryableSites = readySites.filter((site) => site.todayStatus === 'failed')
  const visiblePendingSites = intersectSitesById(visibleSites, pendingSites)
  const visibleBalanceSites = intersectSitesById(visibleSites, balanceSites)
  const visibleRetryableSites = intersectSitesById(visibleSites, retryableSites)
  const selectedIds = new Set(selectedSiteIds)
  const selectedSites = sites.filter((site) => selectedIds.has(site.id))
  const selectedPendingSites = intersectSitesById(selectedSites, pendingSites)
  const selectedBalanceSites = intersectSitesById(selectedSites, balanceSites)
  const selectedRetryableSites = intersectSitesById(selectedSites, retryableSites)
  const selectedEnabledSites = selectedSites.filter((site) => site.enabled)
  const selectedDisabledSites = selectedSites.filter((site) => !site.enabled)
  const visibleSelectionCount = visibleSites.filter((site) => selectedIds.has(site.id)).length
  const allVisibleSelected = visibleSites.length > 0 && visibleSelectionCount === visibleSites.length
  const selectedOutsideViewCount = selectedSites.length - visibleSelectionCount
  const hasScopedView = filter !== 'all' || Boolean(search.trim())
  const batchResults = batchRun?.results ?? []
  const settledBatchIds = new Set(batchResults.filter((result) => result.status !== 'running').map((result) => result.siteId))
  const batchHasRunningResults = batchResults.some((result) => result.status === 'running')
  const completePercent = enabledCheckinCount ? Math.round(completedToday / enabledCheckinCount * 100) : 0
  const siteCounts: Record<SiteFilter, number> = {
    all: sites.length,
    checkin: sites.filter(isCheckinSite).length,
    account: sites.filter((site) => site.mode === 'account').length,
    bookmark: sites.filter((site) => site.mode === 'bookmark').length,
    attention: needsAttention,
    completed: completedToday,
  }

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

  async function runCheckin(options: { site?: Site; retryOnly?: boolean; targets?: Site[]; scope?: 'filtered' | 'selected' } = {}) {
    if (actionBusy || checkinRef.current) return
    const { site, retryOnly = false, targets: scopedTargets, scope } = options
    const targets = site ? [site] : scopedTargets ?? (retryOnly ? retryableSites : pendingSites)
    if (!targets.length) return
    const batchScope = site ? 'single' : scope ?? (scopedTargets ? 'filtered' : 'all')
    const generation = workspaceGeneration.current
    checkinRef.current = true
    setBatchRun({
      siteIds: targets.map((target) => target.id),
      results: targets.map((target) => ({ siteId: target.id, status: 'running', message: '等待本次签到进入执行队列。' })),
      previousRunAt: Object.fromEntries(targets.map((target) => [target.id, target.lastRunAt])),
      awaitingResponse: true,
      scope: batchScope,
    })
    setBatchPanelOpen(true)
    setBusyAction(site ? `checkin:${site.id}` : batchScope === 'all' ? 'checkin:all' : `checkin:${batchScope}`)
    setAppError('')
    try {
      const response = await api.checkin(targets.map((target) => target.id))
      if (generation !== workspaceGeneration.current) return
      const results = targets.map((target) => response.results.find((result) => result.siteId === target.id) ?? {
        siteId: target.id, status: 'needs_action', message: '网站配置可能已变化，未返回运行结果，请刷新后核实。',
      })
      setBatchRun((current) => current ? { ...current, results, awaitingResponse: false } : current)
      const completed = results.filter((result) => ['success', 'already'].includes(result.status)).length
      const running = results.filter((result) => result.status === 'running').length
      const attention = results.length - completed - running
      showNotice(`已完成 ${completed} 个站点${running ? '，' + running + ' 个等待确认' : ''}${attention ? '，' + attention + ' 个需处理' : ''}。`, attention || running ? 'attention' : 'success')
      await refreshDashboard()
    } catch (error) {
      if (generation === workspaceGeneration.current) {
        setBatchRun((current) => current ? {
          ...current,
          awaitingResponse: false,
          results: current.results.map((result) => result.status === 'running'
            ? { ...result, status: 'needs_action', message: '签到请求未能确认完成，请查看签到记录核实后再重试。' }
            : result),
        } : current)
        handleError(error)
      }
    } finally {
      if (generation === workspaceGeneration.current) {
        checkinRef.current = false
        setBusyAction(null)
      }
    }
  }

  async function refreshBalances(targets: Site[], scope: BatchScope) {
    if (actionBusy || !targets.length) return
    const generation = workspaceGeneration.current
    const ids = targets.map((target) => target.id)
    setBusyAction(`balance:${scope}`)
    setRefreshingSiteIds(ids)
    setAppError('')
    try {
      const response = await api.refreshBalances(ids)
      if (generation !== workspaceGeneration.current) return
      const successful = response.results.filter((result) => result.status === 'success').length
      const attention = ids.length - successful
      const message = scope === 'single'
        ? `${targets[0].name} · ${response.results[0]?.message ?? '未返回查询结果，请检查站点设置。'}`
        : `${balanceScopeLabels[scope]} · 已更新 ${successful} / ${ids.length} 个站点的余额。${attention ? attention + ' 个未更新，请查看卡片提示。' : ''}`
      showNotice(message, attention ? 'attention' : 'success')
      await refreshDashboard()
    } catch (error) {
      if (generation === workspaceGeneration.current) handleError(error)
    } finally {
      if (generation === workspaceGeneration.current) {
        setBusyAction(null)
        setRefreshingSiteIds([])
      }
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
      if (site.balanceSupported && site.enabled) {
        showNotice(`${site.name} · 已保存凭据，正在验证并查询余额…`)
        setRefreshingSiteIds([site.id])
        try {
          const response = await api.refreshBalances([site.id])
          if (generation !== workspaceGeneration.current) return
          const result = response.results[0]
          if (result?.status === 'success') {
            const needsManualCheckin = isCheckinSite(site) && ['needs_auth', 'needs_action'].includes(site.todayStatus ?? '')
            showNotice(`${site.name} · 验证通过，余额已更新。${needsManualCheckin ? '请手动补签今天的任务。' : ''}`)
          } else {
            showNotice(`${site.name} · 凭据已保存。${result?.message ?? '未能确认余额，请稍后刷新。'}`, 'attention')
          }
        } catch (error) {
          if (generation !== workspaceGeneration.current) return
          if (isUnauthorized(error)) {
            handleError(error)
            return
          }
          showNotice(`${site.name}的凭据已保存，余额暂未更新，可稍后点击刷新。`, 'attention')
        }
      } else {
        showNotice(`${site.name} · 凭据已保存。${site.enabled ? '可在下次签到时验证。' : '网站已停用，启用后可验证。'}`)
      }
      await refreshDashboard()
    } catch (error) {
      if (generation !== workspaceGeneration.current) return
      handleError(error)
      throw error
    } finally {
      if (generation === workspaceGeneration.current) {
        setBusyAction(null)
        setRefreshingSiteIds([])
      }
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

  function toggleVisibleSiteSelection() {
    const visibleIds = new Set(visibleSites.map((site) => site.id))
    if (!visibleIds.size) return
    setSelectedSiteIds((current) => {
      const allSelected = [...visibleIds].every((id) => current.includes(id))
      return allSelected
        ? current.filter((id) => !visibleIds.has(id))
        : [...new Set([...current, ...visibleIds])]
    })
  }

  async function bulkToggleSites(siteIds: string[], enabled: boolean) {
    if (actionBusy) return
    const targets = sites.filter((site) => siteIds.includes(site.id) && site.enabled !== enabled)
    if (!targets.length) {
      setDialog(null)
      showNotice(`所选网站已全部${enabled ? '启用' : '停用'}。`)
      return
    }
    const generation = workspaceGeneration.current
    setBusyAction('bulk-site-toggle')
    setAppError('')
    const succeededIds: string[] = []
    const failedIds: string[] = []
    try {
      for (let index = 0; index < targets.length; index += 5) {
        const group = targets.slice(index, index + 5)
        const results = await Promise.allSettled(group.map((site) => api.updateSite(site.id, { enabled })))
        if (generation !== workspaceGeneration.current) return
        let authorizationError: unknown = null
        results.forEach((result, resultIndex) => {
          if (result.status === 'fulfilled') succeededIds.push(group[resultIndex].id)
          else if (isUnauthorized(result.reason)) authorizationError ??= result.reason
          else failedIds.push(group[resultIndex].id)
        })
        if (authorizationError) {
          handleError(authorizationError)
          return
        }
      }
      if (generation !== workspaceGeneration.current) return
      setDialog(null)
      setSelectedSiteIds((current) => current.filter((id) => !succeededIds.includes(id)))
      await refreshDashboard(false)
      if (generation !== workspaceGeneration.current) return
      showNotice(failedIds.length
        ? `已${enabled ? '启用' : '停用'} ${succeededIds.length} 个站点；${failedIds.length} 个未成功，仍保留选中以便重试。`
        : `已${enabled ? '启用' : '停用'} ${succeededIds.length} 个站点。` , failedIds.length ? 'attention' : 'success')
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
    const waitingToday = Math.max(0, enabledCheckinCount - completedToday)
    const blockedToday = Math.max(0, waitingToday - pendingSites.length)
    const dailySummary = enabledCheckinCount === 0
      ? '添加常用站点并配置凭据，即可在这里查看每日签到进度。'
      : waitingToday === 0
        ? '所有已启用的签到站点均已完成，今天可以收工了。'
        : pendingSites.length > 0
          ? '已就绪 ' + pendingSites.length + ' 个站点可立即运行' + (blockedToday > 0 ? '，另有 ' + blockedToday + ' 个站点需先处理凭据' : '') + '。'
          : '剩余站点暂未就绪，先处理凭据或运行提示后再继续签到。'
    const dailyScopeNote = pendingSites.length > 0 ? '一键签到覆盖全部可运行站点，不受下方筛选影响。' : ''
    const dailyButtonLabel = busyAction?.startsWith('checkin')
      ? '正在签到…'
      : enabledCheckinCount === 0
        ? '一键签到'
        : waitingToday === 0
          ? '今日已完成'
          : pendingSites.length > 0
            ? '一键签到 · ' + pendingSites.length
            : '暂无可运行站点'
    return (
      <>
        <div className="overview-command">
          <section className="daily-panel" aria-label="今日签到进度">
            <div className="daily-panel-copy">
              <div className="daily-panel-meta">
                <span className="daily-panel-icon"><CheckCheck size={18} /></span>
                <span className="daily-date">{formatDateLong(new Date().toISOString())}</span>
                <span className={`daily-schedule ${settings.autoEnabled ? 'daily-schedule-on' : ''}`}>
                  <span aria-hidden="true" />
                  {settings.autoEnabled ? '每天 ' + String(settings.dailyHour).padStart(2, '0') + ':00 自动运行' : '自动调度已暂停'}
                </span>
              </div>
              <h2 className="daily-title">{enabledCheckinCount === 0 ? '从添加签到网站开始' : waitingToday === 0 ? '今日签到已全部完成' : '今天还有 ' + waitingToday + ' 个站点待完成'}</h2>
              <p className="daily-subtitle">{dailySummary} {dailyScopeNote} <span>北京时间</span></p>
            </div>
            <div className="daily-panel-progress">
              <div
                className="daily-ring"
                role={enabledCheckinCount > 0 ? 'progressbar' : undefined}
                aria-label={enabledCheckinCount > 0 ? '今日签到完成比例' : undefined}
                aria-valuemin={enabledCheckinCount > 0 ? 0 : undefined}
                aria-valuemax={enabledCheckinCount > 0 ? enabledCheckinCount : undefined}
                aria-valuenow={enabledCheckinCount > 0 ? completedToday : undefined}
                aria-valuetext={enabledCheckinCount > 0 ? completedToday + ' / ' + enabledCheckinCount + ' 个站点已完成' : undefined}
              >
                <span className="daily-ring-track" style={{ background: `conic-gradient(#f1ca6c ${completePercent}%, rgba(255,255,255,.16) 0)` }} />
                <span className="daily-ring-value"><strong>{completedToday}</strong><small>/ {enabledCheckinCount}</small></span>
              </div>
              <span className="daily-ring-label">{enabledCheckinCount ? completePercent + '% 已完成' : '暂无签到站点'}</span>
            </div>
            <div className="daily-panel-actions">
              <button type="button" className="button button-primary daily-primary" onClick={() => void runCheckin()} disabled={actionBusy || pendingSites.length === 0}>
                {busyAction?.startsWith('checkin') ? <LoaderCircle size={16} className="spin" /> : <Play size={15} fill="currentColor" />}
                {dailyButtonLabel}
              </button>
              {retryableSites.length > 0 && <button type="button" className="button button-outline" onClick={() => void runCheckin({ retryOnly: true })} disabled={actionBusy}><RotateCcw size={15} /> 重试异常 · {retryableSites.length}</button>}
              {!pendingSites.length && needsAttention > 0 && <button type="button" className="text-action" onClick={() => { setFilter('attention'); setSearch('') }}>处理凭据与运行提示 <ArrowRight size={14} /></button>}
            </div>
          </section>

          <div className="metrics-grid">
            <MetricCard label="已知美元余额" value={balanceSummary.USD.count ? (hideBalances ? '••••' : formatBalanceValue(balanceSummary.USD.value, 'USD')) : '—'} detail={balanceSummary.USD.count ? `${balanceSummary.USD.count} 个账户 · ${balanceSummary.USD.staleCount} 个需刷新` : '暂无成功查询记录'} icon={Wallet} tone="green" onClick={() => { setFilter('all'); setSearch('') }} />
            <MetricCard label="已知原始额度" value={balanceSummary.quota.count ? (hideBalances ? '••••' : formatBalanceValue(balanceSummary.quota.value, 'quota')) : '—'} detail={balanceSummary.quota.count ? `${balanceSummary.quota.count} 个账户 · ${balanceSummary.quota.staleCount} 个需刷新` : '暂无成功查询记录'} icon={Wallet} tone="blue" onClick={() => { setFilter('all'); setSearch('') }} />
            <MetricCard label="已添加网站" value={sites.length} detail="查看全部网站" icon={LayoutDashboard} tone="blue" onClick={() => { setFilter('all'); setSearch('') }} />
            <MetricCard label="今日已完成" value={completedToday} detail="查看完成站点" icon={CheckCheck} tone="green" onClick={() => { setFilter('completed'); setSearch('') }} />
            <MetricCard label="需要关注" value={needsAttention} detail="查看待处理事项" icon={AlertTriangle} tone="amber" onClick={() => { setFilter('attention'); setSearch('') }} />
            <MetricCard label="自动任务" value={automaticCount} detail={settings.autoEnabled ? '已开启每日调度' : '调度已暂停'} icon={CalendarClock} tone="violet" onClick={() => setSection('automation')} />
          </div>
        </div>

        {batchRun && (
          <details className="batch-panel" open={batchPanelOpen} onToggle={(event) => setBatchPanelOpen(event.currentTarget.open)}>
            <summary className="batch-summary">
              <span>{batchRun.awaitingResponse || batchHasRunningResults ? <LoaderCircle size={17} className="spin" /> : <CheckCheck size={17} />}{batchScopeLabels[batchRun.scope]} · {batchRun.awaitingResponse ? '签到进行中' : batchHasRunningResults ? '等待确认' : '本次签到结果'}</span>
              <span role="status">{settledBatchIds.size} / {batchRun.siteIds.length} 个状态已更新</span>
              <ChevronRight size={16} className="batch-chevron" />
            </summary>
            <div className="batch-result-list">
              {batchRun.siteIds.map((id) => {
                const site = sites.find((item) => item.id === id)
                const result = batchResults.find((item) => item.siteId === id)
                return (
                  <div className="batch-result-row" key={id}>
                    <div>
                      <strong>{site?.name ?? '网站已移除'}</strong>
                      <p>{result?.message ?? '请查看运行记录核实状态'}</p>
                      {site?.balanceSupported && <CheckinBeforeBalance balance={result?.balanceBefore ?? null} emptyLabel={result?.status === 'running' ? '等待查询结果' : '尚未记录'} hideBalances={hideBalances} />}
                    </div>
                    <StatusPill status={result?.status ?? (busyAction?.startsWith('checkin') ? (site?.status === 'running' ? 'running' : '等待结果') : 'needs_action')} />
                    {site && result?.status === 'failed' && (
                      <button type="button" className="text-action" onClick={() => void runCheckin({ site })} disabled={actionBusy}>重试</button>
                    )}
                    {site && result?.status === 'needs_auth' && (
                      <button type="button" className="text-action" onClick={() => setDialog({ type: 'credentials', site })} disabled={actionBusy}>更新凭据</button>
                    )}
                    {site && result?.status === 'needs_action' && <a className="text-action" href={site.url} target="_blank" rel="noopener noreferrer">打开原站 <ExternalLink size={13} /></a>}
                  </div>
                )
              })}
            </div>
          </details>
        )}

        <section className="section-block" aria-labelledby="sites-heading">
          <div className="section-heading-row">
            <div>
              <span className="section-kicker">站点工作区</span>
              <h2 id="sites-heading">我的网站</h2>
            </div>
          </div>

          <div className="site-toolbar">
            <div className="filter-tabs" role="group" aria-label="筛选网站">
              {filterItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={filter === item.id}
                  className={filter === item.id ? 'filter-tab active' : 'filter-tab'}
                  onClick={() => setFilter(item.id)}
                >
                  {item.label}
                  <span>{siteCounts[item.id]}</span>
                </button>
              ))}
            </div>
            <div className="site-toolbar-controls">
              <label className="site-sort"><span className="sr-only">网站排序</span><select value={siteSort} onChange={(event) => setSiteSort(event.target.value)}><option value="default">默认排序</option><option value="attention">需处理优先</option><option value="name">名称排序</option></select></label>
            <label className="search-field">
              <Search size={16} aria-hidden="true" />
              <span className="sr-only">搜索网站名称或网址</span>
              <input type="search" placeholder="搜索网站" value={search} onChange={(event) => setSearch(event.target.value)} />
              {search && <button type="button" aria-label="清空搜索" onClick={() => setSearch('')}><X size={14} /></button>}
            </label>
            </div>
          </div>
          <div className="site-results-count">
            <span>显示 {visibleSites.length} / {sites.length} 个网站{selectedSites.length > 0 ? ` · 已选 ${selectedSites.length}` : ''}</span>
            <div className="site-results-controls">
              {visibleSites.length > 0 && <button type="button" className="text-action" onClick={toggleVisibleSiteSelection} disabled={actionBusy}>{allVisibleSelected ? '取消选择当前列表' : `选择当前列表 · ${visibleSites.length}`}</button>}
              {hasScopedView && <button type="button" className="text-action" onClick={() => { setFilter('all'); setSearch('') }}><X size={13} /> 清除筛选</button>}
            </div>
          </div>

          {selectedSites.length > 0 && (
            <section className="site-selection-actions" aria-label="所选网站批量操作">
              <div className="site-selection-summary" aria-live="polite">
                <strong>已选 {selectedSites.length} 个网站</strong>
                <button type="button" className="text-action site-selection-clear" onClick={() => setSelectedSiteIds([])} disabled={actionBusy}>清除选中</button>
                <span>{selectedOutsideViewCount > 0 ? `其中 ${selectedOutsideViewCount} 个当前被筛选隐藏，` : ''}待签到 {selectedPendingSites.length} 个，可刷新余额 {selectedBalanceSites.length} 个。</span>
              </div>
              <div className="site-selection-controls">
                {selectedPendingSites.length > 0 && <button type="button" className="button button-primary" onClick={() => void runCheckin({ targets: selectedPendingSites, scope: 'selected' })} disabled={actionBusy}><Play size={14} /> 签到选中待办</button>}
                {selectedRetryableSites.length > 0 && <button type="button" className="button button-outline" onClick={() => void runCheckin({ targets: selectedRetryableSites, scope: 'selected' })} disabled={actionBusy}><RotateCcw size={14} /> 重试选中失败</button>}
                {selectedBalanceSites.length > 0 && <button type="button" className="button button-outline" onClick={() => void refreshBalances(selectedBalanceSites, 'selected')} disabled={actionBusy}><RefreshCw size={14} className={busyAction === 'balance:selected' ? 'spin' : undefined} /> 刷新选中余额 · {selectedBalanceSites.length}</button>}
                {selectedEnabledSites.length > 0 && <button type="button" className="button button-outline" onClick={() => setDialog({ type: 'bulk-toggle', enabled: false, siteIds: selectedEnabledSites.map((site) => site.id) })} disabled={actionBusy}><Power size={14} /> 停用 {selectedEnabledSites.length} 个</button>}
                {selectedDisabledSites.length > 0 && <button type="button" className="button button-outline" onClick={() => setDialog({ type: 'bulk-toggle', enabled: true, siteIds: selectedDisabledSites.map((site) => site.id) })} disabled={actionBusy}><Power size={14} /> 启用 {selectedDisabledSites.length} 个</button>}
              </div>
            </section>
          )}

          {hasScopedView && visibleSites.length > 0 && (
            <div className="site-scope-actions" role="group" aria-label="当前列表批量操作">
              <span>仅操作当前列表中已就绪的网站。</span>
              <div>
                {visiblePendingSites.length > 0 && <button type="button" className="button button-outline" onClick={() => void runCheckin({ targets: visiblePendingSites })} disabled={actionBusy}><Play size={14} /> 签到当前列表 · {visiblePendingSites.length}</button>}
                {visibleRetryableSites.length > 0 && <button type="button" className="button button-outline" onClick={() => void runCheckin({ targets: visibleRetryableSites })} disabled={actionBusy}><RotateCcw size={14} /> 重试当前异常 · {visibleRetryableSites.length}</button>}
                {visibleBalanceSites.length > 0 && <button type="button" className="button button-outline" onClick={() => void refreshBalances(visibleBalanceSites, 'filtered')} disabled={actionBusy}><RefreshCw size={14} className={busyAction === 'balance:filtered' ? 'spin' : undefined} /> 刷新列表余额 · {visibleBalanceSites.length}</button>}
                {visiblePendingSites.length === 0 && visibleBalanceSites.length === 0 && <span className="site-scope-empty">当前列表暂无可签到或刷新余额的网站</span>}
              </div>
            </div>
          )}

          {visibleSites.length > 0 ? (
            <div className="site-grid">
              {visibleSites.map((site) => (
                <SiteCard
                  key={site.id}
                  site={site}
                  busy={actionBusy}
                  running={site.enabled && isCheckinSite(site) && busyAction === 'checkin:' + site.id}
                  queued={Boolean(batchRun?.scope !== 'single' && busyAction?.startsWith('checkin') && batchRun?.siteIds.includes(site.id) && site.status !== 'running' && !settledBatchIds.has(site.id))}
                  refreshingBalance={refreshingSiteIds.includes(site.id)}
                  hideBalances={hideBalances}
                  onCheckin={(selected) => void runCheckin({ site: selected })}
                  onRefreshBalance={(selected) => void refreshBalances([selected], 'single')}
                  onEdit={(selected) => setDialog({ type: 'site', site: selected })}
                  onCredentials={(selected) => setDialog({ type: 'credentials', site: selected })}
                  onDelete={(selected) => setDialog({ type: 'delete', site: selected })}
                  onToggleEnabled={(selected) => void updateSite(selected, { enabled: !selected.enabled })}
                  selected={selectedIds.has(site.id)}
                  onToggleSelection={(selected) => setSelectedSiteIds((current) => current.includes(selected.id)
                    ? current.filter((id) => id !== selected.id)
                    : [...current, selected.id])}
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
              <div><span className="section-kicker">运行动态</span><h2>最近运行</h2></div>
              <button type="button" className="text-action view-all-action" onClick={() => setSection('history')}>查看全部 <ChevronRight size={15} /></button>
            </div>
            <div className="recent-run-list">{runs.slice(0, 3).map((run) => <RunRow key={run.id} run={run} hideBalances={hideBalances} />)}</div>
          </section>
        )}
      </>
    )
  }

  function renderHistory() {
    return <HistoryPanel key={dashboard!.ownerId} runs={runs} sites={sites} hasMoreRuns={dashboard!.runHistory.hasMore} onOverview={() => setSection('overview')} hideBalances={hideBalances} />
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
            <span className="selection-count">{automaticCount} 个可运行{blockedAutomationCount ? ' · ' + blockedAutomationCount + ' 个需改用令牌' : ''}</span>
          </div>
          {automatableSites.length > 0 ? (
            <div className="automation-site-list">
              {automatableSites.map((site) => {
                const needsPassword = requiresPasswordLogin(site) && site.credentialKind !== 'password'
                const needsVerification = requiresInteractiveVerification(site)
                const unavailable = !site.enabled || !site.credentialConfigured || needsPassword || needsVerification
                const statusMessage = !site.enabled ? '站点已停用'
                  : needsVerification ? '密码登录需要验证，请改用令牌'
                    : needsPassword ? '请配置账户密码'
                      : !site.credentialConfigured ? '请先配置凭据' : null
                return (
                  <div className={`automation-site-row ${unavailable ? 'automation-site-unavailable' : ''}`} key={site.id}>
                    <div className="automation-site-mark">{site.name.slice(0, 1).toUpperCase()}</div>
                    <div className="automation-site-copy">
                      <strong>{site.name}</strong>
                      <span>{site.mode === 'login' ? '登录奖励' : '每日签到'} · {siteProtocolLabel(site)}</span>
                    </div>
                    <div className="automation-site-status">
                      {statusMessage ? <span className="inline-warning">{statusMessage}</span> : <span className="inline-ready"><CheckCheck size={13} /> 可自动运行</span>}
                    </div>
                    {needsVerification && <button type="button" className="text-action automation-token-action" onClick={() => setDialog({ type: 'credentials', site })} disabled={actionBusy}>改用令牌</button>}
                    <button
                      type="button"
                      className={`switch ${site.autoEnabled ? 'switch-on' : ''}`}
                      role="switch"
                      aria-checked={site.autoEnabled}
                      aria-label={`${site.name}自动任务`}
                      disabled={actionBusy || (unavailable && !site.autoEnabled)}
                      onClick={() => void updateSite(site, { autoEnabled: !site.autoEnabled })}
                    ><span /></button>
                  </div>
                )
              })}
            </div>
          ) : (
            <EmptyState icon={<CalendarClock size={23} />} title="还没有可运行的站点" body="添加支持的签到站点并配置凭据后，就能在这里安排自动任务。" action={<button type="button" className="button button-outline" onClick={() => setDialog({ type: 'site', site: null })}>添加签到站点 <Plus size={15} /></button>} />
          )}
        </section>

        <div className="automation-note"><CircleHelp size={16} /><p>支持账号密码的站点会在每次运行前自动登录。若站点要求验证码或双重验证（如 Turnstile、TOTP），请打开原站完成验证，或改用登录令牌。</p></div>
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
          {(section === 'overview' || section === 'history') && (
            <div className={`overview-header-actions ${section === 'history' ? 'history-header-actions' : ''}`}>
              <button type="button" className="button button-outline header-privacy" onClick={() => setHideBalances((hidden) => !hidden)} aria-label={hideBalances ? '显示余额' : '隐藏余额'} aria-pressed={hideBalances} title={hideBalances ? '点击显示账户余额' : '点击隐藏账户余额'}>
                {hideBalances ? <Eye size={15} /> : <EyeOff size={15} />}{hideBalances ? '显示余额' : '隐藏余额'}
              </button>
              {section === 'overview' && <>
              <button type="button" className="button button-outline header-balance" onClick={() => void refreshBalances(balanceSites, 'all')} disabled={actionBusy || !balanceSites.length} title={`刷新全部 ${balanceSites.length} 个可查询网站，不受筛选影响`}>
                <RefreshCw size={15} className={busyAction === 'balance:all' ? 'spin' : undefined} />刷新余额
              </button>
              <button type="button" className="button button-outline header-model-check" onClick={() => setDialog({ type: 'model-check' })} disabled={actionBusy}><Cpu size={15} />模型检测</button>
              <button type="button" className="button button-primary header-add" onClick={() => setDialog({ type: 'site', site: null })} disabled={actionBusy}><Plus size={16} /> 添加网站</button>
              </>}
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
        {syncFailed && !appError && <div className="app-alert" role="status"><AlertTriangle size={16} /><span>同步暂时中断，当前显示上次获取的数据。</span><button type="button" className="text-action" onClick={() => void refreshDashboard(false)} disabled={actionBusy}>重新连接</button></div>}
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
      {dialog?.type === 'model-check' && <ModelCheckModal onClose={() => setDialog(null)} />}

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
      {dialog?.type === 'bulk-toggle' && (
        <ConfirmModal
          title={`${dialog.enabled ? '启用' : '停用'} ${dialog.siteIds.length} 个网站？`}
          message={dialog.enabled
            ? `将启用所选 ${dialog.siteIds.length} 个网站。此操作不会自动开始签到。`
            : `将停用所选 ${dialog.siteIds.length} 个网站。签到站点之后不会参与自动签到；正在运行的签到不会被中断。凭据和历史记录会保留。`}
          busy={busyAction === 'bulk-site-toggle'}
          error={appError}
          confirmLabel={busyAction === 'bulk-site-toggle' ? '正在更新…' : dialog.enabled ? '确认启用' : '确认停用'}
          confirmTone="primary"
          icon="power"
          onClose={() => setDialog(null)}
          onConfirm={() => void bulkToggleSites(dialog.siteIds, dialog.enabled)}
        />
      )}
    </div>
  )
}

function GlobePlaceholder() {
  return <span className="empty-globe"><Activity size={22} /><span /></span>
}

export default App
