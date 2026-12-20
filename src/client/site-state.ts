import { hasLoginChallenge, protocolSupportsPassword } from '../shared/checkin'
import type { Balance, CheckinResult, Site } from './types'

export const BALANCE_STALE_AFTER_MS = 24 * 60 * 60 * 1000

export function isBalanceStale(balance: Balance | null, now = Date.now()) {
  if (balance?.status !== 'success') return false
  const checkedAt = Date.parse(balance.checkedAt)
  return !Number.isFinite(checkedAt) || now - checkedAt > BALANCE_STALE_AFTER_MS
}

export function getBalanceSummary(sites: Site[], now = Date.now()) {
  const totals = {
    USD: { value: 0, count: 0, staleCount: 0 },
    quota: { value: 0, count: 0, staleCount: 0 },
  }
  for (const site of sites) {
    if (!site.balanceSupported || site.mode === 'bookmark') continue
    const balance = site.balance
    const lastSuccess = balance?.lastSuccess ?? (balance?.status === 'success' && typeof balance.value === 'number' && balance.currency
      ? { value: balance.value, currency: balance.currency, checkedAt: balance.checkedAt }
      : null)
    if (!lastSuccess || !Number.isFinite(lastSuccess.value)) continue
    const total = totals[lastSuccess.currency]
    total.value += lastSuccess.value
    total.count += 1
    if (isBalanceStale({ siteId: site.id, status: 'success', message: '', ...lastSuccess }, now)) total.staleCount += 1
  }
  return totals
}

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
  if (!Number.isFinite(currentAt) || !Number.isFinite(beforeAt) || currentAt <= beforeAt) return null
  if (current.value === before.value) return 0
  const delta = current.value - before.value
  return Number.isFinite(delta) ? delta : null
}

export function reconcileRunningBatchResults(results: CheckinResult[], sites: Site[], previousRunAt: Record<string, string | null>, awaitingResponse = true) {
  return results.map((result) => {
    if (result.status !== 'running') return result
    const site = sites.find((item) => item.id === result.siteId)
    if (!site) return { ...result, status: 'needs_action', message: '网站已不存在，请刷新网站列表。' }
    const hasNewRun = Boolean(site.lastRunAt && site.lastRunAt !== previousRunAt[site.id])
    const snapshot = hasNewRun && site.lastCheckinBalance ? { balanceBefore: site.lastCheckinBalance } : {}
    if (site.status === 'running' || site.todayStatus === 'running') return { ...result, ...snapshot, message: '正在执行签到。' }
    if (!hasNewRun) return awaitingResponse
      ? { ...result, message: '等待本次签到进入执行队列。' }
      : { ...result, status: 'failed', message: '网站刚才正在处理其他请求，本次未签到，请重试。' }
    if (site.todayStatus) return { ...result, ...snapshot, status: site.todayStatus, message: site.lastMessage ?? '运行结果已同步。' }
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

export function usuallyRequiresVerification(url: string) {
  try {
    return ['https://xingchiapi.com', 'https://openminds.one', 'https://jarvisai.to'].includes(new URL(url).origin)
  } catch {
    return false
  }
}

export function requiresInteractiveVerification(site: Pick<Site, 'url' | 'credentialKind'> & Partial<Pick<Site, 'balance' | 'adapter'>>) {
  if (site.credentialKind !== 'password' || site.adapter === 'agentrouter') return false
  if (!site.balance) return usuallyRequiresVerification(site.url)
  return hasLoginChallenge(site.balance) || (usuallyRequiresVerification(site.url) && site.balance.status === 'needs_action'
    && /Turnstile|站点要求验证码或额外验证/.test(site.balance.message))
}

export function canRefreshBalance(site: Site) {
  return site.enabled && site.balanceSupported && site.mode !== 'bookmark' && site.credentialConfigured
    && site.status !== 'running' && !requiresInteractiveVerification(site)
}

export function needsSiteAttention(site: Site, now = Date.now()) {
  if (!site.enabled || site.mode === 'bookmark') return false
  return !site.credentialConfigured
    || (requiresPasswordLogin(site) && site.credentialKind !== 'password')
    || requiresInteractiveVerification(site)
    || (site.credentialKind !== 'password' && Boolean(site.credentialExpiresAt && Date.parse(site.credentialExpiresAt) <= now && !site.hasRefreshToken))
    || Boolean(site.balance && site.balance.status !== 'success')
    || (site.balanceSupported && site.credentialConfigured && isBalanceStale(site.balance, now))
    || (['checkin', 'login'].includes(site.mode) && ['failed', 'needs_auth', 'needs_action'].includes(site.todayStatus ?? ''))
}
