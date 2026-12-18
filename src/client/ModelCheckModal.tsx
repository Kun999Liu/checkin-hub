import { useState } from 'react'
import { ExternalLink, Globe2, KeyRound, LoaderCircle, ShieldCheck, X } from 'lucide-react'
import { api } from './api'
import { Modal } from './components'

export function ModelCheckModal({ onClose }: { onClose: () => void }) {
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [models, setModels] = useState<{ id: string }[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setModels(null)
    try {
      const result = await api.inspectModels(baseUrl.trim(), apiKey)
      setModels(result.models)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '模型检测失败，请检查地址和 API Key。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open title="检测上游模型" onClose={onClose} className="model-check-modal">
      <div className="modal-heading">
        <span className="modal-icon"><Globe2 size={19} /></span>
        <div><h2 id="modal-title">检测上游模型</h2><p>查询 OpenAI 兼容接口可用的模型 ID</p></div>
        <button type="button" className="icon-button modal-close" aria-label="关闭模型检测" onClick={onClose}><X size={17} /></button>
      </div>

      <div className="model-check-help"><ShieldCheck size={14} aria-hidden="true" /> API Key 通过本站服务端代理，仅用于本次检测，不会保存到签到台。请只填写你信任的公网 HTTPS API 地址。</div>

      <form className="modal-form model-check-form" onSubmit={submit} aria-busy={busy}>
        <label className="field-label" htmlFor="model-check-base-url">API Base URL</label>
        <input
          id="model-check-base-url"
          type="url"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
          placeholder="https://api.example.com/v1"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={2048}
          required
          disabled={busy}
        />
        <p className="field-help">填写服务根地址或 API 前缀，例如 <code>https://api.example.com/v1</code>；检测时会请求其 <code>/models</code> 接口。</p>

        <label className="field-label" htmlFor="model-check-api-key">API Key</label>
        <div className="model-key-field"><KeyRound size={15} aria-hidden="true" /><input
          id="model-check-api-key"
          type="password"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder="粘贴上游 API Key"
          autoComplete="new-password"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={4096}
          required
          disabled={busy}
        /></div>

        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="submit" className="button button-primary" disabled={busy || !baseUrl.trim() || !apiKey}>
            {busy ? <><LoaderCircle size={15} className="spin" />正在获取模型列表…</> : <><ExternalLink size={15} />检测模型</>}
          </button>
        </div>
      </form>

      {models && (
        <section className="model-results" aria-live="polite" aria-busy={busy}>
          <div className="model-results-heading">检测完成<span>{models.length} 个模型</span></div>
          {models.length ? <ul className="model-results-list">{models.map(({ id }) => <li key={id}>{id}</li>)}</ul> : <p className="model-results-empty">连接成功，但上游没有返回模型。</p>}
        </section>
      )}
    </Modal>
  )
}
