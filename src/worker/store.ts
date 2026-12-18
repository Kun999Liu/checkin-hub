import type { BalanceRow, Env, RunRow, SiteRow } from './types';
import { localDay, readCheckinConfig, supportsBalance } from './sites';

export async function getSite(env: Env, id: string, ownerId = 'owner'): Promise<SiteRow | null> {
  return env.DB.prepare('SELECT * FROM sites WHERE id = ? AND owner_id = ?').bind(id, ownerId).first<SiteRow>();
}

export async function getSettings(env: Env, ownerId = 'owner') {
  const row = await env.DB.prepare('SELECT auto_enabled, daily_hour FROM user_settings WHERE owner_id = ?').bind(ownerId).first<{ auto_enabled: number; daily_hour: number }>();
  return { autoEnabled: Boolean(row?.auto_enabled), dailyHour: row?.daily_hour ?? 9, timeZone: 'Asia/Shanghai' as const };
}

export async function getDashboard(env: Env, ownerId = 'owner') {
  const day = localDay();
  const [sites, recent, latest, today, balances] = await Promise.all([
    env.DB.prepare('SELECT * FROM sites WHERE owner_id = ? ORDER BY created_at, rowid').bind(ownerId).all<SiteRow>(),
    env.DB.prepare('SELECT * FROM runs WHERE owner_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 100').bind(ownerId).all<RunRow>(),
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
        balance: balance ? { siteId: site.id, value: balance.value, currency: balance.currency, status: balance.status, message: balance.message, checkedAt: balance.checked_at } : null,
        lastCheckinBalance: run?.balance_before_checked_at ? {
          siteId: site.id,
          value: run.balance_before_value ?? null,
          currency: run.balance_before_currency ?? null,
          status: run.balance_before_value !== null && run.balance_before_currency ? 'success' : 'failed',
          message: run.balance_before_value !== null && run.balance_before_currency ? '签到前余额' : '签到前余额未能获取',
          checkedAt: run.balance_before_checked_at,
        } : null,
        status,
        lastRunAt: run?.started_at ?? null,
        lastSuccessAt: lastSuccesses.get(site.id) ?? null,
        lastMessage: run?.status === 'running' && !running.has(site.id) ? '上次执行中断，请重试' : run?.message ?? null,
        todayStatus: running.has(site.id) ? 'running' : run?.day === day ? status : null,
      };
    }),
    runs: recent.results.map((run) => ({
      id: run.id,
      siteId: run.site_id,
      siteName: run.site_name,
      trigger: run.trigger,
      status: run.status === 'running' && !running.has(run.site_id) ? 'failed' : run.status,
      message: run.status === 'running' && !running.has(run.site_id) ? '执行中断，请重试' : run.message,
      startedAt: run.started_at,
      finishedAt: run.finished_at,
      day: run.day,
    })),
    settings: await getSettings(env, ownerId),
  };
}
