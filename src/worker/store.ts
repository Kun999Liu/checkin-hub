import type { Env, RunRow, SiteRow } from './types';
import { localDay, readCheckinConfig } from './sites';

export async function getSite(env: Env, id: string): Promise<SiteRow | null> {
  return env.DB.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
}

export async function getSettings(env: Env) {
  const row = await env.DB.prepare('SELECT * FROM settings WHERE id = 1').first<{ auto_enabled: number; daily_hour: number }>();
  return { autoEnabled: Boolean(row?.auto_enabled), dailyHour: row?.daily_hour ?? 9, timeZone: 'Asia/Shanghai' as const };
}

export async function getDashboard(env: Env) {
  const day = localDay();
  const [sites, recent, latest, today] = await Promise.all([
    env.DB.prepare('SELECT * FROM sites ORDER BY created_at, rowid').all<SiteRow>(),
    env.DB.prepare('SELECT * FROM runs ORDER BY started_at DESC, rowid DESC LIMIT 100').all<RunRow>(),
    env.DB.prepare('SELECT * FROM runs WHERE id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY site_id ORDER BY started_at DESC, rowid DESC) AS position FROM runs) WHERE position = 1)').all<RunRow>(),
    env.DB.prepare('SELECT site_id, MAX(finished_at) AS last_success_at FROM runs WHERE status IN (?, ?) GROUP BY site_id').bind('success', 'already').all<{ site_id: string; last_success_at: string }>(),
  ]);
  const lastRuns = new Map(latest.results.map((run) => [run.site_id, run]));
  const lastSuccesses = new Map(today.results.map((row) => [row.site_id, row.last_success_at]));
  const locks = await env.DB.prepare('SELECT site_id FROM execution_locks WHERE expires_at > ?').bind(Date.now()).all<{ site_id: string }>();
  const running = new Set(locks.results.map((row) => row.site_id));
  return {
    sites: sites.results.map((site) => {
      const run = lastRuns.get(site.id);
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
    settings: await getSettings(env),
  };
}
