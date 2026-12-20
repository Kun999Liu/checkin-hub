import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock3,
  Cookie,
  ExternalLink,
  Globe2,
  KeyRound,
  LoaderCircle,
  Pencil,
  Play,
  Power,
  RefreshCw,
  Trash2,
  Wallet,
  X,
} from 'lucide-react'
import type { FormEvent, MouseEvent, ReactNode } from 'react'
import { checkinConfigSchema, hasLoginChallenge, loginChallenges, validatePublicSiteUrl } from '../shared/checkin'
import type { CheckinConfig, CheckinProtocol } from '../shared/checkin'
import type { Balance, Run, Site, SiteInput, SiteMode } from './types'
import { getBalanceDelta, isBalanceStale, needsSiteAttention, requiresInteractiveVerification, supportsPasswordLogin, usuallyRequiresVerification } from './site-state'

const protocolLabels: Record<CheckinProtocol, string> = {
  sub2api: 'Sub2API',
  omniai: 'OmniAI 日历签到',
  casa: '兑换签到',
  newapi: 'New API',
  agentrouter: 'AgentRouter',
  custom: '自定义接口',
  jarvis: '贾维斯福利',
}

export function siteProtocolLabel(site: Site) {
  if (site.mode === 'bookmark') return '书签'
  if (site.url === 'https://jarvisai.to' && site.checkinConfig?.protocol === 'sub2api') return protocolLabels.jarvis
  if (site.checkinConfig) return protocolLabels[site.checkinConfig.protocol]
  return site.adapter === 'agentrouter' ? 'AgentRouter' : 'Sub2API'
}

export function isCheckinSite(site: Site) {
  return site.mode === 'checkin' || site.mode === 'login'
}

export function formatBalanceValue(value: number, currency: 'USD' | 'quota') {
  if (currency === 'quota') return new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
}

export function formatBalanceWithUnit(value: number, currency: 'USD' | 'quota') {
  return formatBalanceValue(value, currency) + (currency === 'quota' ? ' 额度' : '')
}

function formatBalanceDelta(delta: number, currency: 'USD' | 'quota') {
  if (delta !== 0 && Math.abs(delta) < 0.005) {
    return (delta > 0 ? '增加不足 ' : '减少不足 ') + formatBalanceWithUnit(0.01, currency)
  }
  return (delta > 0 ? '+' : '') + formatBalanceWithUnit(delta, currency)
}

export function CheckinBeforeBalance({ balance, label = '签到前余额', emptyLabel = '未能获取', hideBalances = false }: { balance: Balance | null; label?: string; emptyLabel?: string; hideBalances?: boolean }) {
  const lastSuccess = balance?.lastSuccess ?? (balance?.status === 'success' && typeof balance.value === 'number' && balance.currency
    ? { value: balance.value, currency: balance.currency, checkedAt: balance.checkedAt }
    : null)
  const detail = hideBalances && lastSuccess
    ? '•••• · 最近成功于 ' + formatDate(lastSuccess.checkedAt)
    : balance?.status === 'success' && typeof balance.value === 'number' && balance.currency
      ? formatBalanceWithUnit(balance.value, balance.currency) + ' · 更新于 ' + formatDate(balance.checkedAt)
    : balance
      ? (balance.message.replace(/^签到前余额[：:\s]*/, '') || emptyLabel) + (balance.checkedAt ? ' · 查询于 ' + formatDate(balance.checkedAt) : '')
      : emptyLabel
  return <p className="checkin-before-balance">{label} {detail}</p>
}

const statusDetails: Record<string, { label: string; tone: string; icon: typeof CircleDashed }> = {
  idle: { label: '今日未运行', tone: 'neutral', icon: CircleDashed },
  running: { label: '正在运行', tone: 'running', icon: LoaderCircle },
  queued: { label: '等待执行', tone: 'queued', icon: Clock3 },
  success: { label: '签到成功', tone: 'success', icon: CircleCheck },
  already: { label: '今日已完成', tone: 'success', icon: Check },
  failed: { label: '运行失败', tone: 'danger', icon: CircleX },
  needs_auth: { label: '需要重新登录', tone: 'warning', icon: KeyRound },
  needs_action: { label: '需要手动处理', tone: 'warning', icon: CircleAlert },
}

export function StatusPill({ status }: { status: string | null | undefined }) {
  const details = statusDetails[status ?? 'idle'] ?? { label: status || '状态未知', tone: 'neutral', icon: CircleDashed }
  const Icon = details.icon
  return (
    <span className={`status-pill status-${details.tone}`}>
      <Icon size={14} aria-hidden="true" />
      {details.label}
    </span>
  )
}

export function Modal({
  open,
  onClose,
  children,
  className = '',
}: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  className?: string
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialogRef.current
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (open && element && !element.open) element.showModal()
    return () => {
      if (element?.open) element.close()
      previousFocus?.focus()
    }
  }, [open])

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="modal-title"
      className={`modal ${className}`}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onClick={(event: MouseEvent<HTMLDialogElement>) => {
        if (event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose()
      }}
    >
      {children}
    </dialog>
  )
}

function prefersLoginToken(site: Site) {
  if (!supportsPasswordLogin(site) || site.adapter === 'agentrouter') return false
  if (site.credentialKind === 'password') return requiresInteractiveVerification(site)
  return usuallyRequiresVerification(site.url)
}

export function SiteCard({
  site,
  busy,
  running,
  queued = false,
  selected = false,
  refreshingBalance,
  onCheckin,
  onRefreshBalance,
  onEdit,
  onCredentials,
  onDelete,
  onToggleEnabled,
  onToggleSelection,
  hideBalances = false,
}: {
  site: Site
  busy: boolean
  running: boolean
  queued?: boolean
  selected?: boolean
  refreshingBalance: boolean
  onCheckin: (site: Site) => void
  onRefreshBalance: (site: Site) => void
  onEdit: (site: Site) => void
  onCredentials: (site: Site) => void
  onDelete: (site: Site) => void
  onToggleEnabled: (site: Site) => void
  onToggleSelection?: (site: Site) => void
  hideBalances?: boolean
}) {
  const Icon = site.credentialKind === 'cookie' ? Cookie : KeyRound
  const adapterLabel = siteProtocolLabel(site)
  const modeLabel = site.mode === 'login' ? '登录奖励' : site.mode === 'checkin' ? '每日签到' : site.mode === 'account' ? '仅查询余额' : '仅收藏'
  const currentStatus = site.todayStatus ?? (site.status === 'running' ? 'running' : 'idle')
  const isRunning = running || site.status === 'running'
  const attention = needsSiteAttention(site)
  const needsInteractiveVerification = requiresInteractiveVerification(site)
  const isDone = currentStatus === 'success' || currentStatus === 'already'
  const balance = site.balance
  const currentBalance = balance?.status === 'success' && typeof balance.value === 'number' && Number.isFinite(balance.value) && balance.currency
    ? balance
    : null
  const hasCurrentBalance = currentBalance !== null
  const displayBalance = currentBalance ?? (balance?.lastSuccess
    ? { siteId: balance.siteId, status: 'success' as const, message: '上次成功查询', ...balance.lastSuccess }
    : null)
  const hasBalance = displayBalance !== null
  const balanceIsStale = hasBalance && isBalanceStale(displayBalance)
  const checkinBalanceDelta = currentBalance ? getBalanceDelta(currentBalance, site.lastCheckinBalance) : null
  const expiresAt = site.credentialExpiresAt ? Date.parse(site.credentialExpiresAt) : null
  const credentialExpired = expiresAt !== null && expiresAt <= Date.now()
  const cardStateClass = !site.enabled ? 'site-card--disabled' : attention ? 'site-card--attention' : queued ? 'site-card--queued' : isDone ? 'site-card--done' : ''
  const balanceIsQuota = displayBalance?.currency === 'quota'
  const balanceTitle = balanceIsQuota ? '原始额度' : '可用余额'
  const balanceState = refreshingBalance
    ? { label: '正在查询', tone: 'running' }
    : !balance
      ? { label: '尚未查询', tone: 'neutral' }
      : balance.status === 'needs_auth'
        ? { label: '需要更新凭据', tone: 'warning' }
        : balance.status === 'needs_action'
          ? { label: '需要手动处理', tone: 'warning' }
          : balance.status === 'failed'
            ? { label: '最近查询失败', tone: 'danger' }
            : hasBalance
              ? balanceIsStale
                ? { label: '需刷新余额', tone: 'warning' }
                : { label: '余额已更新', tone: 'success' }
              : { label: '尚未查询', tone: 'neutral' }

  return (
    <article className={'site-card ' + cardStateClass + (selected ? ' site-card--selected' : '')} data-mode={site.mode} aria-label={site.name}>
      <div className="site-card-top">
        <div className="site-identity">
          <span className="site-mark" aria-hidden="true">{site.name.trim().slice(0, 1).toUpperCase() || <Globe2 size={21} />}</span>
          <div className="site-title-wrap">
            <h3>{site.name}</h3>
            <div className="site-url-line">
              <span className="site-type">{adapterLabel}</span>
              <span className="metadata-separator" aria-hidden="true">·</span>
              <span>{modeLabel}</span>
            </div>
          </div>
        </div>
        {onToggleSelection && (
          <label className="site-card-select">
            <input type="checkbox" checked={selected} aria-label={`选择${site.name}`} onChange={() => onToggleSelection(site)} disabled={busy} />
          </label>
        )}
        <button
          type="button"
          className={`switch ${site.enabled ? 'switch-on' : ''}`}
          role="switch"
          aria-checked={site.enabled}
          aria-label={`${site.name}启用状态`}
          onClick={() => onToggleEnabled(site)}
          disabled={busy}
        >
          <span />
        </button>
      </div>

      <a className={`site-url ${site.credentialConfigured ? 'site-url-credentialed' : ''}`} href={site.url} target="_blank" rel="noopener noreferrer" aria-label={`在新标签页打开${site.name}`}>
        {site.credentialConfigured ? <><span>打开网站</span><span className="site-url-host">{site.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span></> : site.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}
        <ExternalLink size={13} aria-hidden="true" />
      </a>

      <div className="site-status-row">
        {site.mode === 'bookmark' ? <span className="status-pill status-neutral"><Globe2 size={12} /> 网站书签</span> : site.mode === 'account' ? <span className="status-pill status-neutral"><Wallet size={12} /> 余额账户</span> : <StatusPill status={isRunning ? 'running' : queued ? 'queued' : currentStatus} />}
        {site.mode !== 'bookmark' && (
          <span className={`credential-state ${site.credentialConfigured ? 'credential-ready' : 'credential-missing'}`}>
            <Icon size={13} aria-hidden="true" />
            {site.credentialConfigured ? (site.credentialKind === 'cookie' ? 'Cookie 已保存' : site.credentialKind === 'password' ? '账号密码已保存' : '凭据已保存') : '未配置凭据'}
          </span>
        )}
      </div>

      <div className="site-message">
        {site.mode === 'bookmark'
          ? '快捷入口，不参与每日签到。'
          : needsInteractiveVerification ? '请改用登录令牌。若原站已取消额外验证，可重新验证密码。'
          : site.mode === 'account' ? (site.credentialKind === 'password' ? '查询此账户的可用余额，执行前自动登录。' : '查询此账户的可用余额。')
          : site.lastMessage
            ? `${!site.todayStatus && site.lastRunAt ? `上次运行 ${formatDate(site.lastRunAt)} · ` : ''}${site.lastMessage}`
            : site.lastRunAt ? `最近运行于 ${formatDate(site.lastRunAt)}` : site.credentialConfigured ? (site.credentialKind === 'password' ? '账号密码已保存，执行时自动登录。' : '尚未运行，现在即可开始。') : '配置凭据后即可开始每日签到。'}
      </div>

      {site.balanceSupported && site.mode !== 'bookmark' && (
        <div className="site-card-balance">
          <div className="site-balance-heading">
            <span>{balanceTitle}</span>
            <span className={'balance-state balance-state-' + balanceState.tone} title={balanceIsStale ? '余额超过 24 小时未刷新' : undefined}>{balanceState.label}</span>
            {site.mode !== 'account' && (
              <button type="button" className="icon-button balance-refresh" onClick={() => onRefreshBalance(site)} disabled={busy || isRunning || !site.enabled || !site.credentialConfigured || needsInteractiveVerification} aria-label={`刷新${site.name}余额`} title={needsInteractiveVerification ? '请改用令牌或重新验证' : !site.credentialConfigured ? '请先配置凭据' : '刷新余额'}>
                <RefreshCw size={16} className={refreshingBalance ? 'spin' : undefined} />
              </button>
            )}
          </div>
          <strong className={hasBalance ? `balance-value${balanceIsStale ? ' balance-value-stale' : ''}` : 'balance-placeholder'}>
            {hasBalance ? (
              <>
                <span className="balance-number">{hideBalances ? '••••' : formatBalanceValue(displayBalance.value!, displayBalance.currency!)}</span>
                {balanceIsQuota && !hideBalances && <span className="balance-unit">额度</span>}
              </>
            ) : '—'}
          </strong>
          <p className={balance && balance.status !== 'success' ? 'balance-detail balance-error' : 'balance-detail'}>
            {refreshingBalance ? '正在查询余额…' : balance && balance.status !== 'success' && balance.lastSuccess
              ? `上次成功于 ${formatDate(balance.lastSuccess.checkedAt)} · 本次查询失败：${balance.message}`
              : balance ? (hasCurrentBalance ? `更新于 ${formatDate(balance.checkedAt)}` : balance.message)
              : site.credentialConfigured ? '点击刷新获取当前余额' : '配置凭据后可查询余额'}
          </p>
          {displayBalance?.currency === 'quota' && <span className="balance-unit-note">单位按站点原始额度显示</span>}
          {balance && !hasCurrentBalance && !refreshingBalance && !balance.lastSuccess && <span className="balance-checked">查询于 {formatDate(balance.checkedAt)}</span>}
          {site.mode !== 'account' && site.lastRunAt && <CheckinBeforeBalance balance={site.lastCheckinBalance} label="最近签到前余额" emptyLabel="尚未记录" hideBalances={hideBalances} />}
          {site.mode !== 'account' && checkinBalanceDelta !== null && hasBalance && (
            <p className={`checkin-balance-delta ${checkinBalanceDelta > 0 ? 'checkin-balance-delta-positive' : checkinBalanceDelta < 0 ? 'checkin-balance-delta-negative' : ''}`} title="这是当前余额与最近签到前快照的净变化，可能包含签到后的使用或调整。">
              {hideBalances ? '较最近签到前金额已隐藏' : `较最近签到前 ${formatBalanceDelta(checkinBalanceDelta, currentBalance!.currency!)}`}
            </p>
          )}
        </div>
      )}
      {site.credentialConfigured && site.credentialKind !== 'password' && site.credentialExpiresAt && (
        <p className={`credential-expiry ${credentialExpired ? 'credential-expired' : ''}`}>
          <Clock3 size={12} />{credentialExpired ? site.hasRefreshToken ? '令牌已过期，将尝试自动续期' : '令牌已过期，请更新 auth_token' : `令牌有效期至 ${formatDate(site.credentialExpiresAt)}`}
        </p>
      )}

      <div className="site-card-actions">
        {isCheckinSite(site) && !site.credentialConfigured && (
          <button type="button" className="button button-primary button-small site-card-primary" onClick={() => onCredentials(site)} disabled={busy}>
            <KeyRound size={15} />配置凭据
          </button>
        )}
        {isCheckinSite(site) && site.credentialConfigured && (
          needsInteractiveVerification ? (
            <button type="button" className="button button-primary button-small site-card-primary" onClick={() => onCredentials(site)} disabled={busy}>
              <KeyRound size={15} />改用令牌
            </button>
          ) : (
            <button
              type="button"
              className="button button-primary button-small site-card-primary"
              onClick={() => onCheckin(site)}
              disabled={busy || isRunning || queued || isDone || !site.enabled}
              title={!site.enabled ? '先启用此站点' : undefined}
            >
              {isRunning ? <LoaderCircle className="spin" size={15} /> : queued ? <Clock3 size={15} /> : isDone ? <Check size={15} /> : <Play size={14} fill="currentColor" />}
              {isRunning ? '运行中' : queued ? '等待结果' : isDone ? '今日已完成' : site.mode === 'login' ? '领取奖励' : '立即签到'}
            </button>
          )
        )}
        {site.mode === 'account' && !site.credentialConfigured && (
          <button type="button" className="button button-primary button-small site-card-primary" onClick={() => onCredentials(site)} disabled={busy}>
            <KeyRound size={15} />配置凭据
          </button>
        )}
        {site.mode === 'account' && site.credentialConfigured && needsInteractiveVerification && (
          <button type="button" className="button button-primary button-small site-card-primary" onClick={() => onCredentials(site)} disabled={busy}>
            <KeyRound size={15} />改用令牌
          </button>
        )}
        {site.mode === 'account' && site.credentialConfigured && !needsInteractiveVerification && (
          <button type="button" className="button button-primary button-small site-card-primary" onClick={() => onRefreshBalance(site)} disabled={busy || isRunning || !site.enabled || !site.credentialConfigured}>
            <RefreshCw size={14} className={refreshingBalance ? 'spin' : undefined} />{refreshingBalance ? '查询中' : '刷新余额'}
          </button>
        )}
        {site.mode === 'bookmark' ? (
          <a className="button button-primary button-small site-card-primary bookmark-open" href={site.url} target="_blank" rel="noopener noreferrer">打开网站 <ArrowUpRight size={14} /></a>
        ) : needsInteractiveVerification && site.balanceSupported ? (
          <button type="button" className="button button-outline button-small" onClick={() => onRefreshBalance(site)} disabled={busy || isRunning || !site.enabled} title="用已保存的账号密码再试一次，只查询余额">
            <RefreshCw size={14} className={refreshingBalance ? 'spin' : undefined} />{refreshingBalance ? '验证中' : '重新验证'}
          </button>
        ) : site.credentialConfigured ? (
          <button type="button" className="button button-outline button-small" onClick={() => onCredentials(site)} disabled={busy}>
            <Icon size={14} />更新凭据
          </button>
        ) : null}
      </div>

      <div className="site-card-footer">
        <button type="button" className="text-action" onClick={() => onEdit(site)} disabled={busy}>
          <Pencil size={13} /> 编辑
        </button>
        <button type="button" className="text-action danger-action" onClick={() => onDelete(site)} disabled={busy}>
          <Trash2 size={13} /> 删除
        </button>
        {site.hasRefreshToken && <span className="refresh-hint"><RefreshCw size={12} /> 含刷新令牌</span>}
      </div>
    </article>
  )
}

function adapterForUrl(value: string) {
  try {
    const url = new URL(value)
    if (url.username || url.password) return 'none'
    if (url.origin === 'https://agentrouter.org') return 'agentrouter'
    return ['https://xingchiapi.com', 'https://sub.omniai.cc', 'https://apikey.casa'].includes(url.origin) ? 'sub2api' : 'none'
  } catch {
    return 'none'
  }
}

function protocolForUrl(value: string): CheckinProtocol {
  try {
    const origin = new URL(value).origin
    if (origin === 'https://jarvisai.to') return 'jarvis'
    if (origin === 'https://sub.omniai.cc') return 'omniai'
    if (origin === 'https://apikey.casa') return 'casa'
  } catch {
    return 'sub2api'
  }
  return 'sub2api'
}

export function SiteEditorModal({
  site,
  busy,
  onClose,
  onSave,
}: {
  site: Site | null
  busy: boolean
  onClose: () => void
  onSave: (input: SiteInput) => Promise<void>
}) {
  const [name, setName] = useState(site?.name ?? '')
  const [url, setUrl] = useState(site?.url ?? '')
  const [mode, setMode] = useState<SiteMode>(site?.mode ?? 'bookmark')
  const [protocol, setProtocol] = useState<CheckinProtocol | 'auto'>(site?.checkinConfig?.protocol ?? 'auto')
  const [path, setPath] = useState(site?.checkinConfig?.path ?? '/api/checkin')
  const [method, setMethod] = useState<'GET' | 'POST'>(site?.checkinConfig?.method ?? 'POST')
  const [body, setBody] = useState(site?.checkinConfig?.body ?? '')
  const [successPath, setSuccessPath] = useState(site?.checkinConfig?.successPath ?? 'success')
  const [successValue, setSuccessValue] = useState(JSON.stringify(site?.checkinConfig?.successValue === undefined ? true : site.checkinConfig.successValue))
  const [error, setError] = useState('')
  const adapter = adapterForUrl(url)
  const usePreset = protocol === 'agentrouter' || (protocol === 'auto' && (adapter !== 'sub2api' || mode === 'account')) || (protocol === 'custom' && mode === 'account')
  const effectiveProtocol = usePreset ? protocolForUrl(url) : protocol

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const trimmedName = name.trim()
    const trimmedUrl = url.trim()
    try {
      validatePublicSiteUrl(trimmedUrl)
    } catch (urlError) {
      setError(urlError instanceof Error ? urlError.message : '请输入有效的公网 HTTPS 网址。')
      return
    }
    if (!trimmedName) {
      setError('请填写网站名称。')
      return
    }
    try {
      let checkinConfig: CheckinConfig | null = null
      if (mode === 'login') {
        if (adapter !== 'agentrouter' || site?.checkinConfig) checkinConfig = { protocol: 'agentrouter' }
      } else if ((mode === 'checkin' || mode === 'account') && effectiveProtocol !== 'auto') {
        if (effectiveProtocol === 'custom') {
          let parsedValue: unknown
          try {
            parsedValue = JSON.parse(successValue)
          } catch {
            setError('成功值需填写有效 JSON 值，例如 true、0 或 "ok"。')
            return
          }
          const parsed = checkinConfigSchema.safeParse({
            protocol: 'custom',
            path: path.trim(),
            method,
            ...(method === 'POST' && body.trim() ? { body: body.trim() } : {}),
            successPath: successPath.trim(),
            successValue: parsedValue,
          })
          if (!parsed.success) {
            setError(parsed.error.issues[0]?.message ?? '请检查自定义签到接口配置。')
            return
          }
          checkinConfig = parsed.data
        } else {
          checkinConfig = { protocol: effectiveProtocol }
        }
      }
      await onSave({ name: trimmedName, url: trimmedUrl, mode, checkinConfig })
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '保存失败，请稍后重试。')
    }
  }

  return (
    <Modal open title={site ? '编辑网站' : '添加网站'} onClose={onClose}>
      <div className="modal-heading">
        <span className="modal-icon"><Globe2 size={19} /></span>
        <div>
          <h2 id="modal-title">{site ? '编辑网站' : '添加网站'}</h2>
          <p>管理站点信息和签到方式。</p>
        </div>
        <button type="button" className="icon-button modal-close" onClick={onClose} aria-label="关闭">
          <X size={19} />
        </button>
      </div>
      <form className="modal-form" onSubmit={submit}>
        <label className="field-label" htmlFor="site-name">网站名称</label>
        <input id="site-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="例如 星辰 API" autoFocus maxLength={60} />

        <label className="field-label" htmlFor="site-url">网站地址</label>
        <input id="site-url" type="url" inputMode="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com" />
        {site?.lastRunAt && site.url !== url.trim() && <p className="field-help">更改地址会沿用原网站的签到记录和今日状态。要管理另一个网站，请单独添加。</p>}

        <label className="field-label" htmlFor="site-mode">管理方式</label>
        <select id="site-mode" value={mode} onChange={(event) => setMode(event.target.value as SiteMode)}>
          <option value="bookmark">仅收藏，不执行签到</option>
          <option value="checkin">每日签到</option>
          <option value="account">仅查询余额</option>
          <option value="login">重新登录领取奖励</option>
        </select>
        {(mode === 'checkin' || mode === 'account') && (
          <>
            <label className="field-label" htmlFor="site-protocol">{mode === 'account' ? '余额协议' : '签到协议'}</label>
            <select id="site-protocol" value={effectiveProtocol} onChange={(event) => setProtocol(event.target.value as CheckinProtocol | 'auto')}>
              {mode === 'checkin' && adapter === 'sub2api' && <option value="auto">使用此网站的内置适配</option>}
              <option value="sub2api">{mode === 'account' ? 'Sub2API 账户' : 'Sub2API · /api/v1/user/checkin'}</option>
              <option value="omniai">{mode === 'account' ? 'OmniAI 账户' : 'OmniAI 日历 · /api/checkin'}</option>
              <option value="casa">{mode === 'account' ? '兑换签到账户' : '兑换签到 · /api/v1/redeem/checkin'}</option>
              <option value="jarvis">{mode === 'account' ? '贾维斯账户' : '贾维斯福利签到 · /perks/api/checkin'}</option>
              <option value="newapi">{mode === 'account' ? 'New API 账户' : 'New API · /api/user/checkin'}</option>
              {mode === 'checkin' && <option value="custom">自定义签到接口</option>}
            </select>
            <p className="field-help">{mode === 'account' ? '保存后配置凭据，可查询余额。此方式不执行签到。' : '按照网站实际接口选择协议，保存后配置登录凭据。'}</p>
            {mode === 'checkin' && effectiveProtocol === 'jarvis' && <a className="credential-open-link" href="https://jarvisai.to/perks/" target="_blank" rel="noopener noreferrer">打开贾维斯福利页 <ArrowUpRight size={13} /></a>}
            {mode === 'checkin' && effectiveProtocol === 'custom' && (
              <div className="custom-checkin-fields">
                <label className="field-label" htmlFor="checkin-path">签到接口路径</label>
                <input id="checkin-path" value={path} onChange={(event) => setPath(event.target.value)} placeholder="/api/checkin" maxLength={1000} required />
                <p className="field-help">填写网站内以 / 开头的路径，可包含查询参数。</p>
                <label className="field-label" htmlFor="checkin-method">请求方式</label>
                <select id="checkin-method" value={method} onChange={(event) => setMethod(event.target.value as 'GET' | 'POST')}>
                  <option value="POST">POST</option>
                  <option value="GET">GET</option>
                </select>
                {method === 'POST' && (
                  <>
                    <label className="field-label" htmlFor="checkin-body">JSON 请求体 <span className="optional-label">可选</span></label>
                    <textarea id="checkin-body" className="code-input" value={body} onChange={(event) => setBody(event.target.value)} placeholder={'{"action":"checkin"}'} rows={3} maxLength={4000} spellCheck={false} />
                    <p className="field-help">填写接口参数，登录令牌和 Cookie 在保存后的凭据窗口配置。</p>
                  </>
                )}
                <label className="field-label" htmlFor="checkin-success-path">成功字段</label>
                <input id="checkin-success-path" value={successPath} onChange={(event) => setSuccessPath(event.target.value)} placeholder="success 或 data.checked_in" maxLength={150} required />
                <label className="field-label" htmlFor="checkin-success-value">成功值</label>
                <input id="checkin-success-value" className="code-input" value={successValue} onChange={(event) => setSuccessValue(event.target.value)} placeholder={'true、0 或 "ok"'} required />
                <p className="field-help">成功值使用 JSON 格式。响应中对应字段的值与类型都匹配时，才会记录签到成功。</p>
              </div>
            )}
          </>
        )}
        {mode === 'login' && <p className="field-help">适用于 AgentRouter 兼容的账号密码登录接口，奖励需网站返回确认。使用第三方登录或验证码时请打开原站处理。</p>}
        {site?.credentialConfigured && <p className="field-help">更改网站地址或授权协议后，需要重新配置凭据。相同账户切换为仅查余额时保留凭据。</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" className="button button-primary" disabled={busy}>
            {busy && <LoaderCircle size={15} className="spin" />}
            {site ? '保存更改' : '添加网站'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function CredentialsModal({
  site,
  busy,
  onClose,
  onSave,
  onClear,
}: {
  site: Site
  busy: boolean
  onClose: () => void
  onSave: (input: { kind: 'bearer' | 'cookie' | 'password'; value?: string; refreshToken?: string; userId?: string; username?: string; password?: string }) => Promise<void>
  onClear: () => Promise<void>
}) {
  const isAgentRouter = site.adapter === 'agentrouter'
  const preferToken = prefersLoginToken(site)
  const passwordAuthentication = supportsPasswordLogin(site)
  const flexibleAuthentication = site.checkinConfig?.protocol === 'newapi' || site.checkinConfig?.protocol === 'custom'
  const showKindSelector = flexibleAuthentication || (passwordAuthentication && !isAgentRouter)
  const [kind, setKind] = useState<'bearer' | 'cookie' | 'password'>(() => {
    if (preferToken) return 'bearer'
    if (passwordAuthentication) return 'password'
    return flexibleAuthentication && site.credentialKind === 'cookie' ? 'cookie' : 'bearer'
  })
  const [value, setValue] = useState('')
  const [refreshToken, setRefreshToken] = useState('')
  const [userId, setUserId] = useState(site.userId ?? '')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [confirmClear, setConfirmClear] = useState(false)

  async function clear() {
    setError('')
    try {
      await onClear()
    } catch (clearError) {
      setError(clearError instanceof Error ? clearError.message : '清除失败，请稍后重试。')
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (kind === 'password' && (!username.trim() || !password)) {
      setError('请同时填写登录邮箱或账号和密码。')
      return
    }
    if (kind !== 'password' && !value.trim()) {
      setError(kind === 'cookie' ? '请输入登录 Cookie。' : '请输入访问令牌。')
      return
    }
    if (flexibleAuthentication && userId.trim() && !/^\d{1,32}$/.test(userId.trim())) {
      setError('用户 ID 需要填写数字。')
      return
    }
    try {
      await onSave(kind === 'password' ? {
        kind: 'password',
        username: username.trim(),
        password,
      } : {
        kind,
        value: value.trim(),
        ...(!flexibleAuthentication && refreshToken.trim() ? { refreshToken: refreshToken.trim() } : {}),
        ...(flexibleAuthentication && userId.trim() ? { userId: userId.trim() } : {}),
      })
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '保存失败，请稍后重试。')
    }
  }

  return (
    <Modal open title={`${site.name}凭据`} onClose={onClose} className="credential-modal">
      <div className="modal-heading">
        <span className="modal-icon"><KeyRound size={19} /></span>
        <div>
          <h2 id="modal-title">配置凭据</h2>
          <p>{site.name}</p>
        </div>
        <button type="button" className="icon-button modal-close" onClick={onClose} aria-label="关闭">
          <X size={19} />
        </button>
      </div>
      <div className="security-note"><KeyRound size={15} /> 凭据加密保存在服务端，保存后不会再次显示。</div>
      {site.lastRunAt && <p className="field-help">更新凭据会保留签到记录。若要切换账号，请单独添加网站，避免混用余额和今日签到状态。</p>}
      {(preferToken || kind === 'password') && (
        <div className="agentrouter-note" role="note">
          <CircleAlert size={16} />
          <span>{preferToken
            ? hasLoginChallenge(site.balance) && site.balance?.message !== loginChallenges.turnstile
              ? '原站要求额外验证。请在浏览器登录原站后，将登录令牌填入下方。'
              : '此站可能要求 Turnstile 人机验证。浏览器中的验证结果无法同步到签到台，建议使用 Bearer 登录令牌。'
            : isAgentRouter ? '登录奖励以站点确认为准。第三方登录或验证码请在原站处理。'
            : '系统会在签到或查余额前自动登录。遇到验证码或双重验证时，需要在原站手动处理。'}</span>
        </div>
      )}
      <form className="modal-form" onSubmit={submit}>
        {showKindSelector && (
          <>
            <label className="field-label" htmlFor="credential-kind">授权方式</label>
            <select id="credential-kind" value={kind} onChange={(event) => {
              setKind(event.target.value as 'bearer' | 'cookie' | 'password')
              setValue('')
            }}>
              {passwordAuthentication && <option value="password">账号密码登录</option>}
              <option value="bearer">Bearer 登录令牌</option>
              {flexibleAuthentication && <option value="cookie">登录 Cookie</option>}
            </select>
          </>
        )}
        {passwordAuthentication && kind === 'password' ? (
          <>
            <label className="field-label" htmlFor="credential-username">登录邮箱或账号</label>
            <input id="credential-username" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" placeholder={`用于登录 ${site.name} 的邮箱或账号`} autoFocus />
            <label className="field-label" htmlFor="credential-password">账户密码</label>
            <input id="credential-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" placeholder="输入账户密码" />
            {preferToken && <p className="field-help">原站要求额外验证时，仅凭密码无法登录。保存会替换当前凭据。</p>}
            <a className="credential-open-link" href={site.url} target="_blank" rel="noopener noreferrer">打开 {site.name} <ArrowUpRight size={13} /></a>
          </>
        ) : (
          <>
            <label className="field-label" htmlFor="credential-value">{kind === 'cookie' ? '登录 Cookie' : '访问令牌'}</label>
            <textarea
              id="credential-value"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={kind === 'cookie' ? '粘贴请求 Cookie，例如 session=…' : '粘贴 auth_token 或 Bearer 登录令牌'}
              autoComplete="new-password"
              rows={3}
              required
              autoFocus
            />
            <p className="field-help">{kind === 'cookie' ? '填写已登录请求中的 Cookie 字段值。' : '可粘贴纯登录令牌，也可包含 Bearer 前缀。'}</p>
            {flexibleAuthentication ? (
              <>
                <label className="field-label" htmlFor="credential-user-id">用户 ID <span className="optional-label">可选</span></label>
                <input id="credential-user-id" inputMode="numeric" value={userId} onChange={(event) => setUserId(event.target.value)} autoComplete="off" placeholder="网站要求 New-API-User 时填写" maxLength={32} />
                <p className="field-help">部分 New API 网站要求此字段，可从登录后的请求头 New-API-User 获取。</p>
              </>
            ) : (
              <>
                <label className="field-label" htmlFor="credential-refresh">刷新令牌 <span className="optional-label">可选</span></label>
                <input id="credential-refresh" type="password" value={refreshToken} onChange={(event) => setRefreshToken(event.target.value)} autoComplete="new-password" placeholder="粘贴 refresh_token，没有可留空" />
                <p className="field-help">网站未提供此字段时可留空，登录令牌过期后需要重新更新。</p>
              </>
            )}
            <a className="credential-open-link" href={site.url} target="_blank" rel="noopener noreferrer">打开 {site.name} 登录 <ArrowUpRight size={13} /></a>
            <details className="credential-help">
              <summary>如何获取凭证</summary>
              {flexibleAuthentication ? (
                <ol>
                  <li>在自己的浏览器中打开并登录 {site.name}。</li>
                  <li>按 F12 打开开发者工具，在「网络 / Network」中找到网站已登录的{site.mode === 'account' ? '账户' : '签到'}请求。</li>
                  <li>根据请求头选择授权方式，复制 <code>Authorization</code> 中的 Bearer 登录令牌或 <code>Cookie</code> 的值。如有 <code>New-API-User</code>，填入用户 ID。</li>
                </ol>
              ) : (
                <ol>
                  <li>在自己的浏览器中打开并登录 {site.name}。</li>
                  <li>按 F12 打开开发者工具，进入「应用 / Application」中的「本地存储 / Local Storage」。</li>
                  <li>选择当前站点，复制 <code>auth_token</code> 的值到访问令牌。可同时复制 <code>refresh_token</code> 以便令牌过期后刷新。</li>
                </ol>
              )}
            </details>
          </>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        {confirmClear && (
          <div className="inline-confirm" role="alertdialog" aria-label="确认清除凭据">
            <div><strong>清除已保存的凭据？</strong><p>此站点将无法继续{site.mode === 'account' ? '查询余额' : '签到或查询余额'}。</p></div>
            <div className="inline-confirm-actions">
              <button type="button" className="button button-quiet button-small" onClick={() => setConfirmClear(false)}>取消</button>
              <button type="button" className="button button-danger button-small" disabled={busy} onClick={() => void clear()}>确认清除</button>
            </div>
          </div>
        )}
        <div className="modal-actions modal-actions-split">
          <div>
            {site.credentialConfigured && !confirmClear && (
              <button type="button" className="button button-danger-quiet button-small" onClick={() => setConfirmClear(true)} disabled={busy}>清除凭据</button>
            )}
          </div>
          <div className="modal-actions-right">
            <button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>关闭</button>
            <button type="submit" className="button button-primary" disabled={busy}>
              {busy && <LoaderCircle size={15} className="spin" />}
              保存凭据
            </button>
          </div>
        </div>
      </form>
    </Modal>
  )
}

export function ConfirmModal({
  title,
  message,
  busy,
  error,
  confirmLabel = '删除网站',
  confirmTone = 'danger',
  icon = 'delete',
  onClose,
  onConfirm,
}: {
  title: string
  message: string
  busy: boolean
  error?: string
  confirmLabel?: string
  confirmTone?: 'danger' | 'primary'
  icon?: 'delete' | 'power'
  onClose: () => void
  onConfirm: () => void
}) {
  const Icon = icon === 'power' ? Power : Trash2
  return (
    <Modal open title={title} onClose={onClose} className="confirm-modal">
      <div className="confirm-content">
        <span className={`confirm-icon ${icon === 'power' ? 'confirm-icon-neutral' : ''}`}><Icon size={19} /></span>
        <h2>{title}</h2>
        <p>{message}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className={`button ${confirmTone === 'primary' ? 'button-primary' : 'button-danger'}`} onClick={onConfirm} disabled={busy}>
            {busy && <LoaderCircle size={15} className="spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function RunRow({ run, hideBalances = false }: { run: Run; hideBalances?: boolean }) {
  const when = formatDate(run.startedAt)
  return (
    <div className="run-row">
      <span className={`run-marker ${run.status === 'success' || run.status === 'already' ? 'run-marker-success' : run.status === 'failed' ? 'run-marker-danger' : 'run-marker-neutral'}`} aria-hidden="true">
        {run.status === 'success' || run.status === 'already' ? <Check size={13} /> : run.status === 'failed' ? <X size={13} /> : <Clock3 size={13} />}
      </span>
      <div className="run-row-main">
        <div className="run-row-title"><strong>{run.siteName}</strong><StatusPill status={run.status} /></div>
        <p>{run.message}</p>
        {run.balanceBefore && <CheckinBeforeBalance balance={run.balanceBefore} label="签到前余额" hideBalances={hideBalances} />}
        <span className="run-row-meta">{when} <span aria-hidden="true">·</span> {run.trigger === 'scheduled' ? '自动任务' : '手动运行'}</span>
      </div>
    </div>
  )
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode
  title: string
  body: string
  action?: ReactNode
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">{icon}</span>
      <h3>{title}</h3>
      <p>{body}</p>
      {action}
    </div>
  )
}

export function formatDate(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function formatDateLong(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(date)
}
