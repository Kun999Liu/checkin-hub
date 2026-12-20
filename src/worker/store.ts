import type { BalanceRow, BalanceSnapshot, Credential, Env, RunRow, SiteRow } from './types';
import { localDay, readCheckinConfig, supportsBalance } from './sites';
import { encryptCredential } from './security';
import { getTokenExpiry } from '../shared/token';

export async function getSite(env: Env, id: string, ownerId = 'owner'): Promise<SiteRow | null> {
  return env.DB.prepare('SELECT * FROM sites WHERE id = ? AND owner_id = ?').bind(id, ownerId).first<SiteRow>();
}

export async function saveRotatedCredential(env: Env, site: SiteRow, credential: Credential, lockToken: string) {
  const ciphertext = await encryptCredential(credential, site.id, env.ENCRYPTION_KEY);
  const updated = await env.DB.prepare(
    'UPDATE sites SET credential = ?, credential_kind = ?, credential_expires_at = ?, has_refresh_token = ?, user_id = ? '
    + 'WHERE id = ? AND owner_id = ? AND credential = ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ? '
    + 'AND EXISTS (SELECT 1 FROM execution_locks WHERE site_id = sites.id AND token = ? AND expires_at > ?)',
  ).bind(ciphertext, credential.kind, credential.kind === 'password' ? null : getTokenExpiry(credential.value),
    Number(Boolean(credential.refreshToken)), credential.userId ?? null, site.id, site.owner_id ?? 'owner',
    site.credential, site.url, site.adapter, site.mode, site.checkin_config ?? null, lockToken, Date.now()).run();
  return updated.meta.changes ? ciphertext : null;
}

export async function getSettings(env: Env, ownerId = 'owner') {
  const row = await env.DB.prepare('SELECT auto_enabled, daily_hour FROM user_settings WHERE owner_id = ?').bind(ownerId).first<{ auto_enabled: number; daily_hour: number }>();
  return { autoEnabled: Boolean(row?.auto_enabled), dailyHour: row?.daily_hour ?? 9, timeZone: 'Asia/Shanghai' as const };
}

export function presentBalanceBefore(run: Pick<RunRow, 'site_id' | 'balance_before_value' | 'balance_before_currency' | 'balance_before_checked_at'>): BalanceSnapshot | null {
  if (!run.balance_before_checked_at) return null;
  const { balance_before_value: value, balance_before_currency: currency } = run;
  const valid = typeof value === 'number' && Number.isFinite(value) && (currency === 'USD' || currency === 'quota');
  return {
    siteId: run.site_id,
    status: valid ? 'success' : 'failed',
    message: valid ? '签到前余额' : '签到前余额未能获取',
    value: valid ? value : null,
    currency: valid ? currency : null,
    checkedAt: run.balance_before_checked_at,
  };
}

function presentRuns(runs: RunRow[], running: Set<string>) {
  return runs.map((run) => ({
    id: run.id,
    siteId: run.site_id,
    siteName: run.site_name,
    trigger: run.trigger,
    status: run.status === 'running' && !running.has(run.site_id) ? 'failed' : run.status,
    message: run.status === 'running' && !running.has(run.site_id) ? '执行中断，请重试' : run.message,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    day: run.day,
    balanceBefore: presentBalanceBefore(run),
  }));
}

export async function getRunHistoryPage(env: Env, ownerId: string, limit = 100, beforeRunId?: string) {
  let statement = env.DB.prepare('SELECT * FROM runs WHERE owner_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?').bind(ownerId, limit + 1);
  if (beforeRunId) {
    const cursor = await env.DB.prepare('SELECT started_at, rowid FROM runs WHERE owner_id = ? AND id = ?').bind(ownerId, beforeRunId).first<{ started_at: string; rowid: number }>();
    if (!cursor) return null;
    statement = env.DB.prepare('SELECT * FROM runs WHERE owner_id = ? AND (started_at < ? OR (started_at = ? AND rowid < ?)) ORDER BY started_at DESC, rowid DESC LIMIT ?')
      .bind(ownerId, cursor.started_at, cursor.started_at, cursor.rowid, limit + 1);
  }
  const page = await statement.all<RunRow>();
  const hasMore = page.results.length > limit;
  const runs = page.results.slice(0, limit);
  const locks = await env.DB.prepare('SELECT locks.site_id FROM execution_locks AS locks INNER JOIN sites ON sites.id = locks.site_id WHERE sites.owner_id = ? AND locks.expires_at > ?').bind(ownerId, Date.now()).all<{ site_id: string }>();
  return { runs: presentRuns(runs, new Set(locks.results.map((lock) => lock.site_id))), hasMore };
}

export async function getDashboard(env: Env, ownerId = 'owner') {
  const day = localDay();
  const [sites, recent, latest, today, balances] = await Promise.all([
    env.DB.prepare('SELECT * FROM sites WHERE owner_id = ? ORDER BY created_at, rowid').bind(ownerId).all<SiteRow>(),
    env.DB.prepare('SELECT * FROM runs WHERE owner_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 101').bind(ownerId).all<RunRow>(),
    env.DB.prepare('SELECT * FROM runs WHERE owner_id = ? AND id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY site_id ORDER BY started_at DESC, rowid DESC) AS position FROM runs WHERE owner_id = ?) WHERE position = 1)').bind(ownerId, ownerId).all<RunRow>(),
    env.DB.prepare('SELECT site_id, MAX(finished_at) AS last_success_at FROM runs WHERE owner_id = ? AND status IN (?, ?) GROUP BY site_id').bind(ownerId, 'success', 'already').all<{ site_id: string; last_success_at: string }>(),
    env.DB.prepare('SELECT * FROM site_balances WHERE owner_id = ?').bind(ownerId).all<BalanceRow>(),
  ]);
  const lastRuns = new Map(latest.results.map((run) => [run.site_id, run]));
  const lastSuccesses = new Map(today.results.map((row) => [row.site_id, row.last_success_at]));
  const latestBalances = new Map(balances.results.map((row) => [row.site_id, row]));
  const locks = await env.DB.prepare('SELECT locks.site_id FROM execution_locks AS locks INNER JOIN sites ON sites.id = locks.site_id WHERE sites.owner_id = ? AND locks.expires_at > ?').bind(ownerId, Date.now()).all<{ site_id: string }>();
  const running = new Set(locks.results.map((row) => row.site_id));
  return {
    ownerId,
    sites: sites.results.map((site) => {
      const run = lastRuns.get(site.id);
      const balance = latestBalances.get(site.id);
      const status = running.has(site.id) ? 'running' : run?.status === 'running' ? 'failed' : run?.status ?? 'idle';
      return {
        id: site.id,
        name: site.name,
        url: site.url,
        mode: site.mode,
        adapter: site.adapter,
        checkinConfig: readCheckinConfig(site.checkin_config),
        enabled: Boolean(site.enabled),
        autoEnabled: Boolean(site.auto_enabled),
        credentialConfigured: Boolean(site.credential),
        credentialKind: site.credential_kind,
        hasRefreshToken: Boolean(site.has_refresh_token),
        userId: site.user_id,
        credentialExpiresAt: site.credential_expires_at ?? null,
        balanceSupported: supportsBalance(site),
        balance: balance ? {
          siteId: site.id, value: balance.value, currency: balance.currency, status: balance.status, message: balance.message, checkedAt: balance.checked_at,
          lastSuccess: typeof balance.value === 'number' && balance.currency && balance.checked_at
            ? { value: balance.value, currency: balance.currency, checkedAt: balance.checked_at }
            : null,
        } : null,
        lastCheckinBalance: run ? presentBalanceBefore(run) : null,
        status,
        lastRunAt: run?.started_at ?? null,
        lastSuccessAt: lastSuccesses.get(site.id) ?? null,
        lastMessage: run?.status === 'running' && !running.has(site.id) ? '上次执行中断，请重试' : run?.message ?? null,
        todayStatus: running.has(site.id) ? 'running' : run?.day === day ? status : null,
      };
    }),
    runs: presentRuns(recent.results.slice(0, 100), running),
    runHistory: { hasMore: recent.results.length > 100 },
    settings: await getSettings(env, ownerId),
  };
}
