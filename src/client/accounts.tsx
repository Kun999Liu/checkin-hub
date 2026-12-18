import { useCallback, useEffect, useRef, useState } from 'react'
import { KeyRound, LoaderCircle, Plus, RefreshCw, ShieldCheck, Users, X } from 'lucide-react'
import type { FormEvent } from 'react'
import { ApiError, api } from './api'
import { EmptyState, formatDateLong, Modal } from './components'
import type { ManagedUser, SessionUser } from './types'

const passwordHelp = '密码需包含 12–128 个字符。'

function messageFor(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请稍后重试。'
}

export function AccountModal({ user, busy, onClose, onSave }: {
  user: SessionUser
  busy: boolean
  onClose: () => void
  onSave: (currentPassword: string, newPassword: string) => Promise<void>
}) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (newPassword !== confirmation) {
      setError('两次输入的新密码不一致。')
      return
    }
    try {
      await onSave(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setConfirmation('')
    } catch (saveError) {
      setError(messageFor(saveError))
    }
  }

  return (
    <Modal open title="账户设置" onClose={() => { if (!busy) onClose() }}>
      <div className="modal-heading">
        <span className="modal-icon"><KeyRound size={19} /></span>
        <div><h2 id="modal-title">账户设置</h2><p>{user.username} · {user.role === 'admin' ? '管理员' : '会员'}</p></div>
        <button type="button" className="icon-button modal-close" onClick={onClose} disabled={busy} aria-label="关闭"><X size={19} /></button>
      </div>
      <form className="modal-form" onSubmit={submit}>
        <label className="field-label" htmlFor="account-current-password">当前密码</label>
        <input id="account-current-password" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" maxLength={1000} required autoFocus disabled={busy} />
        <label className="field-label" htmlFor="account-new-password">新密码</label>
        <input id="account-new-password" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required disabled={busy} />
        <p className="field-help">{passwordHelp}修改后其他设备需要重新登录。</p>
        <label className="field-label" htmlFor="account-confirm-password">再次输入新密码</label>
        <input id="account-confirm-password" type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required disabled={busy} />
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" className="button button-primary" disabled={busy}>{busy && <LoaderCircle size={15} className="spin" />}修改密码</button>
        </div>
      </form>
    </Modal>
  )
}

type UserDialog = { type: 'create' } | { type: 'reset' | 'toggle'; user: ManagedUser }

function UserEditorModal({ action, busy, onClose, onSave }: {
  action: UserDialog
  busy: boolean
  onClose: () => void
  onSave: (input: { username?: string; password?: string }) => Promise<void>
}) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const toggle = action.type === 'toggle'
  const title = action.type === 'create' ? '创建用户' : action.type === 'reset' ? '重置会员密码' : action.user.disabled ? '启用会员' : '停用会员'

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (!toggle && password !== confirmation) {
      setError('两次输入的密码不一致。')
      return
    }
    if (action.type === 'create' && !/^[a-z0-9_.-]{3,32}$/.test(username.trim())) {
      setError('用户名需为 3–32 个小写字母、数字、下划线、点或短横线。')
      return
    }
    try {
      await onSave(toggle ? {} : { username: username.trim(), password })
      setPassword('')
      setConfirmation('')
      setUsername('')
    } catch (saveError) {
      setError(messageFor(saveError))
    }
  }

  return (
    <Modal open title={title} onClose={() => { if (!busy) onClose() }}>
      <div className="modal-heading">
        <span className="modal-icon"><Users size={19} /></span>
        <div><h2 id="modal-title">{title}</h2>{action.type !== 'create' && <p>{action.user.username}</p>}</div>
        <button type="button" className="icon-button modal-close" onClick={onClose} disabled={busy} aria-label="关闭"><X size={19} /></button>
      </div>
      <form className="modal-form" onSubmit={submit}>
        {action.type === 'create' && (
          <>
            <label className="field-label" htmlFor="member-username">用户名</label>
            <input id="member-username" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="off" minLength={3} maxLength={32} required autoFocus disabled={busy} />
            <p className="field-help">使用 3–32 个小写字母、数字、下划线、点或短横线。</p>
          </>
        )}
        {toggle ? (
          <p className="account-confirm-copy">{action.user.disabled ? '启用后，该会员可以使用自己的账号登录。' : '停用后，该会员的登录会话将失效，无法继续访问签到台。'}</p>
        ) : (
          <>
            <label className="field-label" htmlFor="member-password">{action.type === 'create' ? '初始密码' : '新的登录密码'}</label>
            <input id="member-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required autoFocus={action.type === 'reset'} disabled={busy} />
            <p className="field-help">{passwordHelp}{action.type === 'reset' && '重置后，该会员需要使用新密码重新登录。'}</p>
            <label className="field-label" htmlFor="member-confirm-password">再次输入密码</label>
            <input id="member-confirm-password" type="password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="new-password" minLength={12} maxLength={128} required disabled={busy} />
          </>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>取消</button>
          <button type="submit" className={`button ${toggle && !action.user.disabled ? 'button-danger' : 'button-primary'}`} disabled={busy}>
            {busy && <LoaderCircle size={15} className="spin" />}{action.type === 'create' ? '创建用户' : action.type === 'reset' ? '确认重置密码' : action.user.disabled ? '确认启用' : '确认停用'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function UserManagement({ onSessionError }: { onSessionError: (error: unknown) => void }) {
  const [users, setUsers] = useState<ManagedUser[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [action, setAction] = useState<UserDialog | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const loadUsers = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const response = await api.getUsers()
      if (!mounted.current) return
      setUsers(response.users)
    } catch (loadError) {
      if (!mounted.current) return
      setError(messageFor(loadError))
      if (loadError instanceof ApiError && (loadError.status === 401 || loadError.status === 403 || loadError.code === 'ACCOUNT_CHANGED')) onSessionError(loadError)
    } finally {
      if (mounted.current) setLoading(false)
    }
  }, [onSessionError])

  useEffect(() => { void loadUsers() }, [loadUsers])

  async function saveUser(input: { username?: string; password?: string }) {
    if (!action || busy) return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      if (action.type === 'create') {
        await api.createUser({ username: input.username!, password: input.password! })
        if (!mounted.current) return
        setNotice(`用户 ${input.username} 已创建，可以使用初始密码登录。`)
      } else if (action.type === 'reset') {
        await api.updateUser(action.user.id, { password: input.password! })
        if (!mounted.current) return
        setNotice(`${action.user.username} 的密码已重置。`)
      } else {
        await api.updateUser(action.user.id, { disabled: !action.user.disabled })
        if (!mounted.current) return
        setNotice(`${action.user.username} 已${action.user.disabled ? '启用' : '停用'}。`)
      }
      setAction(null)
      await loadUsers()
    } catch (saveError) {
      if (!mounted.current) return
      if (saveError instanceof ApiError && (saveError.status === 401 || saveError.status === 403 || saveError.code === 'ACCOUNT_CHANGED')) onSessionError(saveError)
      throw saveError
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <section className="user-management" aria-label="用户管理">
      <div className="user-management-toolbar">
        <p>为每位用户分配独立账户，网站、凭据、签到记录和自动任务各自保存。</p>
        <div className="user-management-actions">
          <button type="button" className="button button-outline button-small" disabled={loading || busy} onClick={() => void loadUsers()}><RefreshCw size={14} />刷新</button>
          <button type="button" className="button button-primary button-small" disabled={busy} onClick={() => setAction({ type: 'create' })}><Plus size={15} />创建用户</button>
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="account-status" role="status">{notice}</p>}
      {loading ? <div className="account-loading" role="status"><LoaderCircle size={20} className="spin" />正在读取用户…</div> : users.length ? (
        <div className="managed-user-list">
          {users.map((user) => (
            <article className="managed-user" key={user.id}>
              <span className="managed-user-avatar">{user.role === 'admin' ? <ShieldCheck size={20} /> : user.username.slice(0, 1).toUpperCase()}</span>
              <div className="managed-user-copy"><strong>{user.username}</strong><span>{user.role === 'admin' ? '管理员' : '会员'} · {user.disabled ? '已停用' : '已启用'}</span><small>创建于 {formatDateLong(user.createdAt)}</small></div>
              {user.role === 'member' && (
                <div className="managed-user-actions">
                  <button type="button" className="button button-outline button-small" disabled={busy} onClick={() => setAction({ type: 'reset', user })}>重置密码</button>
                  <button type="button" className={`button button-small ${user.disabled ? 'button-outline' : 'button-danger-quiet'}`} disabled={busy} onClick={() => setAction({ type: 'toggle', user })}>{user.disabled ? '启用' : '停用'}</button>
                </div>
              )}
            </article>
          ))}
        </div>
      ) : <EmptyState icon={<Users size={23} />} title="暂无用户" body="创建用户后，他们就能登录各自的签到空间。" />}
      {action && <UserEditorModal key={action.type === 'create' ? 'create' : `${action.type}:${action.user.id}`} action={action} busy={busy} onClose={() => setAction(null)} onSave={saveUser} />}
    </section>
  )
}
