import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Clock3, Download, Info, LoaderCircle, Search, X } from 'lucide-react'
import { EmptyState, formatDateLong, RunRow } from './components'
import { api } from './api'
import { buildHistoryCsv } from './history-export'
import type { Run, Site } from './types'

export function HistoryPanel({ runs, sites, hasMoreRuns, onOverview, hideBalances = false }: { runs: Run[]; sites: Site[]; hasMoreRuns: boolean; onOverview: () => void; hideBalances?: boolean }) {
  const [allRuns, setAllRuns] = useState(runs)
  const [hasMore, setHasMore] = useState(hasMoreRuns)
  const [loadedOlderPage, setLoadedOlderPage] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [siteId, setSiteId] = useState('all')
  const [status, setStatus] = useState('all')
  const [trigger, setTrigger] = useState('all')
  const [date, setDate] = useState('')
  const hasFilters = siteId !== 'all' || status !== 'all' || trigger !== 'all' || Boolean(date)
  const siteOptions = useMemo(() => {
    const names = new Map(sites.map((site) => [site.id, site.name]))
    for (const run of allRuns) if (!names.has(run.siteId)) names.set(run.siteId, run.siteName)
    return [...names.entries()]
  }, [sites, allRuns])

  useEffect(() => {
    setAllRuns((current) => {
      const currentIds = new Set(current.map((run) => run.id))
      const updates = new Map(runs.map((run) => [run.id, run]))
      const newRuns = runs.filter((run) => !currentIds.has(run.id))
      return [...newRuns, ...current.map((run) => updates.get(run.id) ?? run)]
    })
    if (!loadedOlderPage) setHasMore(hasMoreRuns)
  }, [runs, hasMoreRuns, loadedOlderPage])

  const groups = useMemo(() => {
    const days = new Map<string, Run[]>()
    for (const run of allRuns) {
      const runDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(run.startedAt))
      const matchesStatus = status === 'all'
        || (status === 'completed' && ['success', 'already'].includes(run.status))
        || (status === 'attention' && ['failed', 'needs_auth', 'needs_action'].includes(run.status))
        || status === run.status
      if ((siteId !== 'all' && siteId !== run.siteId) || !matchesStatus
        || (trigger !== 'all' && trigger !== run.trigger) || (date && date !== runDay)) continue
      const group = days.get(runDay) ?? []
      group.push(run)
      days.set(runDay, group)
    }
    return [...days.entries()]
  }, [allRuns, siteId, status, trigger, date])
  const shownCount = groups.reduce((count, [, items]) => count + items.length, 0)
  const balanceCapableSiteIds = new Set(sites.filter((site) => site.balanceSupported).map((site) => site.id))
  const hasUnrecordedBalanceSnapshot = groups.some(([, items]) => items.some((run) => balanceCapableSiteIds.has(run.siteId) && !run.balanceBefore))

  function exportVisibleHistory() {
    const visibleRuns = groups.flatMap(([, items]) => items)
    if (!visibleRuns.length) return
    const dateStamp = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
    const file = new Blob([`\uFEFF${buildHistoryCsv(visibleRuns)}`], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(file)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `checkin-history-${dateStamp}.csv`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  async function loadOlderRuns() {
    if (loadingMore || !hasMore || !allRuns.length) return
    setLoadingMore(true)
    setLoadError('')
    try {
      const page = await api.getRunHistoryPage(allRuns[allRuns.length - 1].id)
      setAllRuns((current) => {
        const currentIds = new Set(current.map((run) => run.id))
        const updates = new Map(page.runs.map((run) => [run.id, run]))
        const newRuns = page.runs.filter((run) => !currentIds.has(run.id))
        return [...current.map((run) => updates.get(run.id) ?? run), ...newRuns]
      })
      setHasMore(page.hasMore)
      setLoadedOlderPage(true)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '加载更早记录失败，请稍后重试。')
    } finally {
      setLoadingMore(false)
    }
  }

  function clearFilters() {
    setSiteId('all')
    setStatus('all')
    setTrigger('all')
    setDate('')
  }

  if (!allRuns.length) return <EmptyState icon={<Clock3 size={23} />} title="还没有签到记录" body="运行一次签到后，可以在这里查看每个站点的结果。" action={<button type="button" className="button button-outline" onClick={onOverview}>前往网站总览 <ArrowRight size={15} /></button>} />

  return (
    <section className="section-block page-section">
      <div className="history-toolbar" aria-label="筛选签到记录">
        <label>
          <span>网站</span>
          <select value={siteId} onChange={(event) => setSiteId(event.target.value)}>
            <option value="all">全部网站</option>
            {siteOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <label>
          <span>运行结果</span>
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="all">全部结果</option>
            <option value="completed">已完成</option>
            <option value="attention">需处理</option>
            <option value="failed">签到失败</option>
            <option value="needs_auth">需更新凭据</option>
            <option value="needs_action">需人工处理</option>
            <option value="running">运行中</option>
          </select>
        </label>
        <label>
          <span>触发方式</span>
          <select value={trigger} onChange={(event) => setTrigger(event.target.value)}>
            <option value="all">全部方式</option>
            <option value="manual">手动运行</option>
            <option value="scheduled">自动任务</option>
          </select>
        </label>
        <label>
          <span>日期 · 北京时间</span>
          <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
        </label>
      </div>
      <div className="history-filter-summary">
        <span>显示 {shownCount} / {allRuns.length} 条已加载记录{hasMore ? ' · 还有更早记录' : ' · 已加载全部记录'}</span>
        <div className="history-summary-actions">
          {shownCount > 0 && <button type="button" className="text-action" onClick={exportVisibleHistory} title="隐私显示只遮蔽页面；导出的 CSV 仍包含余额快照"><Download size={14} /> 导出已加载结果 · {shownCount}</button>}
          {hideBalances && shownCount > 0 && <span className="history-privacy-export-note">CSV 仍包含余额</span>}
          {hasFilters && <button type="button" className="text-action" onClick={clearFilters}><X size={14} /> 清除筛选</button>}
        </div>
      </div>
      {hasUnrecordedBalanceSnapshot && <p className="history-balance-note"><Info size={14} aria-hidden="true" />未保存的历史记录无法补算；后续运行会在支持余额查询的站点自动记录签到前快照。</p>}
      {groups.length ? groups.map(([day, items]) => (
        <section className="history-day" key={day}>
          <div className="history-day-heading"><h2>{formatDateLong(items[0].startedAt)}</h2><span>{items.length} 条</span></div>
          <div className="history-list">{items.map((run) => <RunRow key={run.id} run={run} hideBalances={hideBalances} />)}</div>
        </section>
      )) : <EmptyState icon={<Search size={22} />} title="没有匹配的运行记录" body={hasMore ? '可以调整筛选条件，或继续加载更早记录。' : '可以调整网站、结果、触发方式或日期。'} action={<button type="button" className="button button-outline" onClick={clearFilters}>清除筛选</button>} />}
      {loadError && <p className="history-load-error" role="alert">{loadError}</p>}
      {hasMore && (
        <div className="history-load-more">
          <button type="button" className="button button-outline" onClick={() => void loadOlderRuns()} disabled={loadingMore}>
            {loadingMore ? <LoaderCircle size={15} className="spin" /> : <Clock3 size={15} />}
            {loadingMore ? '正在加载…' : loadError ? '重试加载更早记录' : '加载更早记录'}
          </button>
          <span>每次最多加载 100 条，不会一次拉取全部历史。</span>
        </div>
      )}
    </section>
  )
}
