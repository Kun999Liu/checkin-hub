import { useMemo, useState } from 'react'
import { ArrowRight, Clock3, Search, X } from 'lucide-react'
import { EmptyState, formatDateLong, RunRow } from './components'
import type { Run } from './types'

export function HistoryPanel({ runs, onOverview }: { runs: Run[]; onOverview: () => void }) {
  const [siteId, setSiteId] = useState('all')
  const [status, setStatus] = useState('all')
  const [trigger, setTrigger] = useState('all')
  const [date, setDate] = useState('')
  const hasFilters = siteId !== 'all' || status !== 'all' || trigger !== 'all' || Boolean(date)
  const sites = useMemo(() => [...new Map(runs.map((run) => [run.siteId, run.siteName])).entries()], [runs])
  const groups = useMemo(() => {
    const days = new Map<string, Run[]>()
    for (const run of runs) {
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
  }, [runs, siteId, status, trigger, date])
  const shownCount = groups.reduce((count, [, items]) => count + items.length, 0)

  function clearFilters() {
    setSiteId('all')
    setStatus('all')
    setTrigger('all')
    setDate('')
  }

  if (!runs.length) return <EmptyState icon={<Clock3 size={23} />} title="还没有签到记录" body="运行一次签到后，可以在这里查看每个站点的结果。" action={<button type="button" className="button button-outline" onClick={onOverview}>前往网站总览 <ArrowRight size={15} /></button>} />

  return (
    <section className="section-block page-section">
      <div className="history-toolbar" aria-label="筛选签到记录">
        <label>
          <span>网站</span>
          <select value={siteId} onChange={(event) => setSiteId(event.target.value)}>
            <option value="all">全部网站</option>
            {sites.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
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
      <div className="history-filter-summary"><span>显示 {shownCount} / {runs.length} 条 · 最近 100 条运行记录</span>{hasFilters && <button type="button" className="text-action" onClick={clearFilters}><X size={14} /> 清除筛选</button>}</div>
      {groups.length ? groups.map(([day, items]) => (
        <section className="history-day" key={day}>
          <div className="history-day-heading"><h2>{formatDateLong(items[0].startedAt)}</h2><span>{items.length} 条</span></div>
          <div className="history-list">{items.map((run) => <RunRow key={run.id} run={run} />)}</div>
        </section>
      )) : <EmptyState icon={<Search size={22} />} title="没有匹配的运行记录" body="可以调整网站、结果、触发方式或日期。" action={<button type="button" className="button button-outline" onClick={clearFilters}>清除筛选</button>} />}
    </section>
  )
}
