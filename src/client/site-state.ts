import { protocolSupportsPassword } from '../shared/checkin'
import type { Balance, CheckinResult, Site } from './types'

export function intersectSitesById(orderedSites: Site[], eligibleSites: Site[]) {
  const eligibleIds = new Set(eligibleSites.map((site) => site.id))
  return orderedSites.filter((site) => eligibleIds.has(site.id))
}

export function getBalanceDelta(current: Balance | null, before: Balance | null) {
  if (current?.status !== 'success' || before?.status !== 'success'
    || typeof current.value !== 'number' || !Number.isFinite(current.value)
    || typeof before.value !== 'number' || !Number.isFinite(before.value)
    || !current.currency || current.currency !== before.currency) return null
  const currentAt = Date.parse(current.checkedAt)
  const beforeAt = Date.parse(before.checkedAt)
  if (!Number.isFinite(currentAt) || !Number.isFinite(beforeAt) || currentAt < beforeAt) return null
  return current.value - before.value
}

export function reconcileRunningBatchResults(results: CheckinResult[], sites: Site[], previousRunAt: Record<string, string | null>) {
  return results.map((result) => {
    if (result.status !== 'running') return result
    const site = sites.find((item) => item.id === result.siteId)
    if (!site) return { ...result, status: 'needs_action', message: '网站已不存在，请刷新网站列表。' }
    if (site.status === 'running' || site.todayStatus === 'running') return { ...result, message: '正在执行签到。' }
    if (site.lastRunAt === previousRunAt[site.id]) return { ...result, message: '等待本次签到进入执行队列。' }
    if (site.todayStatus) return { ...result, status: site.todayStatus, message: site.lastMessage ?? '运行结果已同步。' }
    return { ...result, status: 'failed', message: '本次签到未能正常完成，请查看签到记录后重试。' }
  })
}

export function isSiteComplete(site: Site) {
  return (site.mode === 'checkin' || site.mode === 'login')
    && (site.todayStatus === 'success' || site.todayStatus === 'already')
}

export function supportsPasswordLogin(site: Pick<Site, 'adapter' | 'checkinConfig'>) {
  if (site.adapter === 'agentrouter' || site.adapter === 'sub2api') return true
  return site.adapter === 'http' && Boolean(site.checkinConfig && protocolSupportsPassword(site.checkinConfig.protocol))
}

export function requiresPasswordLogin(site: Pick<Site, 'adapter'>) {
  return site.adapter === 'agentrouter'
}

export function requiresInteractiveVerification(site: Pick<Site, 'url' | 'credentialKind'>) {
  if (site.credentialKind !== 'password') return false
  try {
    return ['https://xingchiapi.com', 'https://openminds.one', 'https://jarvisai.to'].includes(new URL(site.url).origin)
  } catch {
    return false
  }
}

export function needsSiteAttention(site: Site, now = Date.now()) {
  if (!site.enabled || site.mode === 'bookmark') return false
  return !site.credentialConfigured
    || (requiresPasswordLogin(site) && site.credentialKind !== 'password')
    || requiresInteractiveVerification(site)
    || (site.credentialKind !== 'password' && Boolean(site.credentialExpiresAt && Date.parse(site.credentialExpiresAt) <= now && !site.hasRefreshToken))
    || Boolean(site.balance && site.balance.status !== 'success')
    || (['checkin', 'login'].includes(site.mode) && ['failed', 'needs_auth', 'needs_action'].includes(site.todayStatus ?? ''))
}
