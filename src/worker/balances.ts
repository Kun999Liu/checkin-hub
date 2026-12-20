import { queryBalance } from './adapters';
import { decryptCredential } from './security';
import { getSite, saveRotatedCredential } from './store';
import { supportsBalance } from './sites';
import type { BalanceResult, BalanceSnapshot, Credential, Env, SiteRow } from './types';

// Only a token rotation made by this check-in may change its expected credential.
export interface CheckinLock {
  token: string;
  site: SiteRow;
}

export function matchesCheckinTarget(site: SiteRow, expected: SiteRow) {
  return site.id === expected.id && site.owner_id === expected.owner_id && site.url === expected.url
    && site.adapter === expected.adapter && site.mode === expected.mode && site.checkin_config === expected.checkin_config
    && site.credential === expected.credential;
}

export async function runBalance(
  env: Env,
  siteId: string,
  ownerId = 'owner',
  execute: (site: SiteRow, credential: Credential) => Promise<BalanceResult> = queryBalance,
  checkin?: CheckinLock,
): Promise<BalanceSnapshot> {
  const snapshot = (result: BalanceResult): BalanceSnapshot => ({
    siteId, status: result.status, message: result.message,
    value: result.status === 'success' ? result.value ?? null : null,
    currency: result.status === 'success' ? result.currency ?? null : null,
    checkedAt: new Date().toISOString(),
  });
  const [account, site] = await Promise.all([
    env.DB.prepare('SELECT disabled FROM users WHERE id = ?').bind(ownerId).first<{ disabled: number }>(),
    getSite(env, siteId, ownerId),
  ]);
  if (!account || account.disabled || !site || !site.enabled) return snapshot({ status: 'needs_action', message: '账号或网站已停用' });
  if (!supportsBalance(site)) return snapshot({ status: 'needs_action', message: '当前网站协议尚不支持余额查询' });
  const token = checkin?.token ?? crypto.randomUUID();
  const now = Date.now();
  if (checkin) {
    const lock = await env.DB.prepare('SELECT site_id FROM execution_locks WHERE site_id = ? AND token = ? AND expires_at > ?')
      .bind(siteId, token, now).first();
    if (!lock) return snapshot({ status: 'needs_action', message: '签到执行锁已失效，请重新刷新余额' });
  } else {
    const lock = await env.DB.prepare(
      'INSERT INTO execution_locks(site_id, token, expires_at) VALUES (?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at WHERE execution_locks.expires_at <= ?',
    ).bind(siteId, token, now + 120000, now).run();
    if (!lock.meta.changes) return snapshot({ status: 'needs_action', message: '网站正在处理请求，请稍后刷新余额' });
  }
  try {
    const fresh = await getSite(env, siteId, ownerId);
    if (!fresh || !fresh.enabled || !supportsBalance(fresh) || (checkin && !matchesCheckinTarget(fresh, checkin.site))) {
      return snapshot({ status: 'needs_action', message: '网站配置刚刚发生变化，请刷新页面' });
    }
    let result: BalanceResult;
    let currentCiphertext = fresh.credential;
    if (!fresh.credential) result = { status: 'needs_auth', message: '请先保存网站的登录凭据' };
    else {
      try {
        const credential = await decryptCredential(fresh.credential, siteId, env.ENCRYPTION_KEY);
        result = await execute(fresh, credential);
        if (result.credential && JSON.stringify(result.credential) !== JSON.stringify(credential)) {
          const ciphertext = await saveRotatedCredential(env, fresh, result.credential, token);
          if (!ciphertext) return snapshot({ status: 'needs_action', message: '凭据或执行状态已变化，请重新刷新余额' });
          currentCiphertext = ciphertext;
          if (checkin) checkin.site = { ...fresh, credential: ciphertext };
        }
      } catch {
        result = { status: 'failed', message: '余额查询失败，请检查网络或重新保存凭据' };
      }
    }
    if (result.status === 'success' && (typeof result.value !== 'number' || !Number.isFinite(result.value) || !['USD', 'quota'].includes(result.currency ?? ''))) {
      result = { status: 'failed', message: '站点未返回有效余额，已保留为未知状态' };
    }
    const value = snapshot(result);
    const saved = await env.DB.prepare(
      'INSERT INTO site_balances(site_id, owner_id, value, currency, status, message, checked_at) '
      + 'SELECT id, owner_id, ?, ?, ?, ?, ? FROM sites WHERE id = ? AND owner_id = ? AND enabled = 1 AND credential IS ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ? '
      + 'AND EXISTS (SELECT 1 FROM execution_locks WHERE site_id = sites.id AND token = ? AND expires_at > ?) '
      + 'ON CONFLICT(site_id) DO UPDATE SET owner_id = excluded.owner_id, status = excluded.status, message = excluded.message, '
      + 'value = CASE WHEN excluded.status = ? THEN excluded.value ELSE site_balances.value END, '
      + 'currency = CASE WHEN excluded.status = ? THEN excluded.currency ELSE site_balances.currency END, '
      + 'checked_at = CASE WHEN excluded.status = ? THEN excluded.checked_at ELSE site_balances.checked_at END',
    ).bind(value.value, value.currency, value.status, value.message, value.checkedAt,
      siteId, ownerId, currentCiphertext, fresh.url, fresh.adapter, fresh.mode, fresh.checkin_config ?? null, token, Date.now(),
      'success', 'success', 'success').run();
    if (!saved.meta.changes) return snapshot({ status: 'needs_action', message: '网站授权或执行状态已变化，请重新刷新余额' });
    const persisted = await env.DB.prepare('SELECT value, currency, checked_at FROM site_balances WHERE site_id = ? AND owner_id = ?')
      .bind(siteId, ownerId).first<Pick<import('./types').BalanceRow, 'value' | 'currency' | 'checked_at'>>();
    const lastSuccess = typeof persisted?.value === 'number' && persisted.currency && persisted.checked_at
      ? { value: persisted.value, currency: persisted.currency, checkedAt: persisted.checked_at }
      : null;
    return { ...value, lastSuccess };
  } finally {
    if (!checkin) await env.DB.prepare('DELETE FROM execution_locks WHERE site_id = ? AND token = ?').bind(siteId, token).run();
  }
}

export async function refreshBalances(env: Env, ids?: string[], ownerId = 'owner') {
  const sites = await env.DB.prepare('SELECT * FROM sites WHERE owner_id = ? AND enabled = 1 ORDER BY created_at, rowid').bind(ownerId).all<SiteRow>();
  const selected = sites.results.filter((site) => supportsBalance(site) && (ids ? ids.includes(site.id) : Boolean(site.credential)));
  const results: BalanceSnapshot[] = [];
  for (let index = 0; index < selected.length; index += 3) {
    results.push(...await Promise.all(selected.slice(index, index + 3).map((site) => runBalance(env, site.id, ownerId))));
  }
  return { results };
}
