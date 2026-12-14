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
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react'
import type { FormEvent, MouseEvent, ReactNode } from 'react'
import type { Run, Site, SiteInput, SiteMode } from './types'

const statusDetails: Record<string, { label: string; tone: string; icon: typeof CircleDashed }> = {
  idle: { label: '今日未运行', tone: 'neutral', icon: CircleDashed },
  running: { label: '正在运行', tone: 'running', icon: LoaderCircle },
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
  title,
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
      aria-label={title}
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

export function SiteCard({
  site,
  busy,
  running,
  onCheckin,
  onEdit,
  onCredentials,
  onDelete,
  onToggleEnabled,
}: {
  site: Site
  busy: boolean
  running: boolean
  onCheckin: (site: Site) => void
  onEdit: (site: Site) => void
  onCredentials: (site: Site) => void
  onDelete: (site: Site) => void
  onToggleEnabled: (site: Site) => void
}) {
  const Icon = site.credentialKind === 'cookie' ? Cookie : KeyRound
  const adapterLabel = site.adapter === 'sub2api' ? 'Sub2API' : site.adapter === 'agentrouter' ? 'AgentRouter' : '书签'
  const modeLabel = site.mode === 'login' ? '登录奖励' : site.mode === 'checkin' ? '每日签到' : '仅收藏'
  const currentStatus = site.todayStatus ?? (site.status === 'running' ? 'running' : 'idle')
  const isRunning = running || site.status === 'running'

  return (
    <article className={`site-card ${site.enabled ? '' : 'site-disabled'}`}>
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

      <a className="site-url" href={site.url} target="_blank" rel="noopener noreferrer" aria-label={`在新标签页打开${site.name}`}>
        {site.url.replace(/^https?:\/\//, '').replace(/\/$/, '')}
        <ExternalLink size={13} aria-hidden="true" />
      </a>

      <div className="site-status-row">
        {site.mode === 'bookmark' ? <span className="status-pill status-neutral"><Globe2 size={12} /> 网站书签</span> : <StatusPill status={isRunning ? 'running' : currentStatus} />}
        {site.mode !== 'bookmark' && (
          <span className={`credential-state ${site.credentialConfigured ? 'credential-ready' : 'credential-missing'}`}>
            <Icon size={13} aria-hidden="true" />
            {site.credentialConfigured ? (site.credentialKind === 'cookie' ? 'Cookie 已保存' : site.credentialKind === 'password' ? '账户已保存' : '凭据已保存') : '未配置凭据'}
          </span>
        )}
      </div>

      <div className="site-message" aria-live="polite">
        {site.mode === 'bookmark'
          ? '打开站点以继续浏览。'
          : site.lastMessage
            ? `${!site.todayStatus && site.lastRunAt ? `上次运行 ${formatDate(site.lastRunAt)} · ` : ''}${site.lastMessage}`
            : site.lastRunAt ? `最近运行于 ${formatDate(site.lastRunAt)}` : '尚无运行记录，配置凭据后即可开始。'}
      </div>

      <div className="site-card-actions">
        {site.mode !== 'bookmark' && (
          <button
            type="button"
            className="button button-primary button-small"
            onClick={() => onCheckin(site)}
            disabled={busy || isRunning || !site.enabled}
            title={!site.enabled ? '先启用此站点' : undefined}
          >
            {isRunning ? <LoaderCircle className="spin" size={15} /> : <Play size={14} fill="currentColor" />}
            {isRunning ? '运行中' : site.mode === 'login' ? '领取奖励' : '立即签到'}
          </button>
        )}
        {site.mode === 'bookmark' ? (
          <a className="button button-outline button-small bookmark-open" href={site.url} target="_blank" rel="noopener noreferrer">打开网站 <ArrowUpRight size={14} /></a>
        ) : (
          <button type="button" className="button button-outline button-small" onClick={() => onCredentials(site)} disabled={busy}>
            <Icon size={14} />
            {site.credentialConfigured ? '凭据' : '配置凭据'}
          </button>
        )}
        <a className="icon-button site-open-icon" href={site.url} target="_blank" rel="noopener noreferrer" aria-label={`打开${site.name}`}>
          <ArrowUpRight size={17} />
        </a>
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
  const [error, setError] = useState('')
  const adapter = adapterForUrl(url)
  const checkinAvailable = adapter !== 'none'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    const trimmedName = name.trim()
    const trimmedUrl = url.trim()
    try {
      const parsedUrl = new URL(trimmedUrl)
      if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) throw new Error()
    } catch {
      setError('请输入不含账户密码的有效 HTTPS 网址。')
      return
    }
    if (!trimmedName) {
      setError('请填写网站名称。')
      return
    }
    if (mode !== 'bookmark' && !checkinAvailable) {
      setError('该站点暂不支持自动签到，请先将它作为书签添加。')
      return
    }
    try {
      await onSave({ name: trimmedName, url: trimmedUrl, mode })
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '保存失败，请稍后重试。')
    }
  }

  return (
    <Modal open title={site ? '编辑网站' : '添加网站'} onClose={onClose}>
      <div className="modal-heading">
        <span className="modal-icon"><Globe2 size={19} /></span>
        <div>
          <h2>{site ? '编辑网站' : '添加网站'}</h2>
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
        <input id="site-url" type="url" inputMode="url" value={url} onChange={(event) => {
          const nextUrl = event.target.value
          const nextAdapter = adapterForUrl(nextUrl)
          setUrl(nextUrl)
          if (mode !== 'bookmark') setMode(nextAdapter === 'agentrouter' ? 'login' : nextAdapter === 'sub2api' ? 'checkin' : 'bookmark')
        }} placeholder="https://example.com" />

        <label className="field-label" htmlFor="site-mode">管理方式</label>
        <select id="site-mode" value={mode} onChange={(event) => setMode(event.target.value as SiteMode)}>
          <option value="bookmark">仅收藏，不执行签到</option>
          {adapter === 'sub2api' && <option value="checkin">每日签到</option>}
          {adapter === 'agentrouter' && <option value="login">登录奖励</option>}
        </select>
        <p className="field-help">
          {checkinAvailable ? '此站点支持配置凭据并执行签到。' : '此网址将作为书签保存。当前可自动签到的站点包括已接入的 Sub2API 和 AgentRouter。'}
        </p>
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
  const [value, setValue] = useState('')
  const [refreshToken, setRefreshToken] = useState('')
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
    if (isAgentRouter && (!username.trim() || !password)) {
      setError('请同时填写账户名称和密码。')
      return
    }
    if (!isAgentRouter && !value.trim()) {
      setError('请输入访问令牌。')
      return
    }
    try {
      await onSave(isAgentRouter ? {
        kind: 'password',
        username: username.trim(),
        password,
      } : {
        kind: 'bearer',
        value: value.trim(),
        ...(refreshToken.trim() ? { refreshToken: refreshToken.trim() } : {}),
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
          <h2>配置凭据</h2>
          <p>{site.name}</p>
        </div>
        <button type="button" className="icon-button modal-close" onClick={onClose} aria-label="关闭">
          <X size={19} />
        </button>
      </div>
      <div className="security-note"><KeyRound size={15} /> 凭据加密保存在服务端，保存后不会再次显示。</div>
      {isAgentRouter && (
        <div className="agentrouter-note" role="note">
          <CircleAlert size={16} />
          <span>使用账户密码重新登录后，奖励需站点返回确认。OAuth 账户或验证码等交互式登录请打开网站完成。</span>
        </div>
      )}
      <form className="modal-form" onSubmit={submit}>
        {isAgentRouter ? (
          <>
            <label className="field-label" htmlFor="credential-username">账户名称</label>
            <input id="credential-username" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="off" placeholder="用于登录 AgentRouter 的账户名称" autoFocus />
            <label className="field-label" htmlFor="credential-password">账户密码</label>
            <input id="credential-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" placeholder="输入账户密码" />
            <p className="field-help">账户信息用于签到时重新登录。若你通过第三方 OAuth 登录，请打开站点完成登录奖励。</p>
            <a className="credential-open-link" href={site.url} target="_blank" rel="noopener noreferrer">打开 {site.name} <ArrowUpRight size={13} /></a>
          </>
        ) : (
          <>
            <label className="field-label" htmlFor="credential-value">访问令牌</label>
            <textarea
              id="credential-value"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="粘贴 auth_token 或 Bearer 令牌"
              autoComplete="new-password"
              rows={3}
              required
              autoFocus
            />
            <p className="field-help">可粘贴纯令牌，也可包含 Bearer 前缀。</p>
            <label className="field-label" htmlFor="credential-refresh">刷新令牌 <span className="optional-label">可选</span></label>
            <input id="credential-refresh" type="password" value={refreshToken} onChange={(event) => setRefreshToken(event.target.value)} autoComplete="new-password" placeholder="粘贴 refresh_token，没有可留空" />
            <details className="credential-help">
              <summary>如何获取凭证</summary>
              <ol>
                <li>在自己的浏览器中打开并登录 {site.name}。</li>
                <li>按 F12 打开开发者工具，进入「应用 / Application」中的「本地存储 / Local Storage」。</li>
                <li>选择当前站点，复制 <code>auth_token</code> 的值到访问令牌。可同时复制 <code>refresh_token</code> 以便令牌过期后刷新。</li>
              </ol>
            </details>
          </>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        {confirmClear && (
          <div className="inline-confirm" role="alertdialog" aria-label="确认清除凭据">
            <div><strong>清除已保存的凭据？</strong><p>此站点将无法继续执行签到。</p></div>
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
  onClose,
  onConfirm,
}: {
  title: string
  message: string
  busy: boolean
  error?: string
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <Modal open title={title} onClose={onClose} className="confirm-modal">
      <div className="confirm-content">
        <span className="confirm-icon"><Trash2 size={19} /></span>
        <h2>{title}</h2>
        <p>{message}</p>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="button button-danger" onClick={onConfirm} disabled={busy}>
            {busy && <LoaderCircle size={15} className="spin" />}
            删除网站
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function RunRow({ run }: { run: Run }) {
  const when = formatDate(run.startedAt)
  return (
    <div className="run-row">
      <span className={`run-marker ${run.status === 'success' || run.status === 'already' ? 'run-marker-success' : run.status === 'failed' ? 'run-marker-danger' : 'run-marker-neutral'}`} aria-hidden="true">
        {run.status === 'success' || run.status === 'already' ? <Check size={13} /> : run.status === 'failed' ? <X size={13} /> : <Clock3 size={13} />}
      </span>
      <div className="run-row-main">
        <div className="run-row-title"><strong>{run.siteName}</strong><StatusPill status={run.status} /></div>
        <p>{run.message}</p>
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
