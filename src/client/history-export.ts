import type { Run } from './types'
import { formatBalanceWithUnit } from './components'

const statusLabels: Record<string, string> = {
  success: '签到成功',
  already: '今日已完成',
  failed: '运行失败',
  needs_auth: '需要重新登录',
  needs_action: '需要手动处理',
  running: '运行中',
}

function csvCell(value: string) {
  const safeValue = /^[\s\uFEFF]*[=+\-@]/u.test(value) ? `'${value}` : value
  return `"${safeValue.replace(/"/g, '""')}"`
}

function formatShanghaiDateTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

export function buildHistoryCsv(runs: Run[]) {
  const rows = [
    ['网站', '运行时间（北京时间）', '运行结果', '触发方式', '结果说明', '签到前余额'],
    ...runs.map((run) => [
      run.siteName,
      formatShanghaiDateTime(run.startedAt),
      statusLabels[run.status] ?? run.status,
      run.trigger === 'scheduled' ? '自动任务' : '手动运行',
      run.message,
      run.balanceBefore?.status === 'success' && typeof run.balanceBefore.value === 'number' && run.balanceBefore.currency
        ? formatBalanceWithUnit(run.balanceBefore.value, run.balanceBefore.currency)
        : run.balanceBefore?.message ?? '',
    ]),
  ]
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
}
