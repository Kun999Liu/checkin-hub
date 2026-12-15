import { decryptCredential, encryptCredential } from './security';
import { executeAdapter } from './adapters';
import { getSite } from './store';
import { localDay, localHour, supportsBalance } from './sites';
import { runBalance } from './balances';
import { getTokenExpiry } from '../shared/token';
import type { CheckinResult, Credential, Env, SiteRow } from './types';

type Trigger = 'manual' | 'scheduled';

export async function runSite(
  env: Env,
  site: SiteRow,
  trigger: Trigger,
  execute?: (site: SiteRow, credential: Credential) => Promise<CheckinResult>,
): Promise<{ siteId: string; status: string; message: string }> {
  const ownerId = site.owner_id ?? 'owner';
  const [account, initialSite] = await Promise.all([
    env.DB.prepare('SELECT disabled FROM users WHERE id = ?').bind(ownerId).first<{ disabled: number }>(),
    getSite(env, site.id, ownerId),
  ]);
  if (!account || account.disabled || !initialSite) return { siteId: site.id, status: 'failed', message: '账号已停用或网站不存在' };
  const token = crypto.randomUUID();
  const now = Date.now();
  const lock = await env.DB.prepare(
    'INSERT INTO execution_locks(site_id, token, expires_at) VALUES (?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at WHERE execution_locks.expires_at <= ?',
  ).bind(site.id, token, now + 120000, now).run();
  if (!lock.meta.changes) return { siteId: site.id, status: 'running', message: '此网站正在执行，请稍候' };

  const runId = crypto.randomUUID();
  let started = false;
  let refreshBalance = false;
  try {
    const fresh = await getSite(env, site.id, ownerId);
    if (!fresh || !fresh.enabled || !['checkin', 'login'].includes(fresh.mode)) return { siteId: site.id, status: 'failed', message: '此网站已停用或未启用签到' };
    const day = localDay();
    const done = await env.DB.prepare('SELECT id FROM runs WHERE owner_id = ? AND site_id = ? AND day = ? AND status IN (?, ?) LIMIT 1')
      .bind(ownerId, site.id, day, 'success', 'already').first();
    if (done) {
      refreshBalance = !execute && supportsBalance(fresh);
      return { siteId: site.id, status: 'already', message: '今天已完成，已跳过重复请求' };
    }

    await env.DB.prepare('INSERT INTO runs(id, owner_id, site_id, site_name, trigger, status, message, started_at, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(runId, ownerId, site.id, fresh.name, trigger, 'running', '正在执行签到', new Date().toISOString(), day).run();
    started = true;
    let result: CheckinResult;
    if (!fresh.credential) {
      result = { status: 'needs_auth', message: '请先配置此网站的签到凭证' };
    } else {
      try {
        const credential = await decryptCredential(fresh.credential, site.id, env.ENCRYPTION_KEY);
        result = await (execute ?? executeAdapter)(fresh, credential);
        if (result.credential && JSON.stringify(result.credential) !== JSON.stringify(credential)) {
          const ciphertext = await encryptCredential(result.credential, site.id, env.ENCRYPTION_KEY);
          await env.DB.prepare('UPDATE sites SET credential = ?, credential_kind = ?, credential_expires_at = ?, has_refresh_token = ?, user_id = ? WHERE id = ? AND owner_id = ? AND credential = ? AND url = ? AND adapter = ? AND checkin_config IS ?')
            .bind(ciphertext, result.credential.kind, getTokenExpiry(result.credential.value), Number(Boolean(result.credential.refreshToken)), result.credential.userId ?? null, site.id, ownerId, fresh.credential, fresh.url, fresh.adapter, fresh.checkin_config ?? null).run();
        }
      } catch {
        result = { status: 'failed', message: '执行失败，请检查网络和凭证配置后重试' };
      }
    }
    await env.DB.prepare('UPDATE runs SET status = ?, message = ?, finished_at = ? WHERE id = ? AND owner_id = ?')
      .bind(result.status, result.message, new Date().toISOString(), runId, ownerId).run();
    refreshBalance = !execute && supportsBalance(fresh) && ['success', 'already'].includes(result.status);
    return { siteId: site.id, status: result.status, message: result.message };
  } catch (error) {
    if (started) {
      await env.DB.prepare('UPDATE runs SET status = ?, message = ?, finished_at = ? WHERE id = ? AND owner_id = ?')
        .bind('failed', '执行中断，请重试', new Date().toISOString(), runId, ownerId).run().catch(() => undefined);
    }
    throw error;
  } finally {
    await env.DB.prepare('DELETE FROM execution_locks WHERE site_id = ? AND token = ?').bind(site.id, token).run();
    if (refreshBalance) await runBalance(env, site.id, ownerId).catch(() => undefined);
  }
}

export async function runCheckins(env: Env, trigger: Trigger, ids?: string[], ownerId = 'owner') {
  const sites = await env.DB.prepare("SELECT * FROM sites WHERE owner_id = ? AND enabled = 1 AND mode IN ('checkin', 'login') ORDER BY created_at, rowid").bind(ownerId).all<SiteRow>();
  const selected = sites.results.filter((site) => (!ids || ids.includes(site.id)) && (trigger !== 'scheduled' || Boolean(site.auto_enabled)));
  const results: { siteId: string; status: string; message: string }[] = [];
  for (let index = 0; index < selected.length; index += 3) {
    const batch = await Promise.all(selected.slice(index, index + 3).map(async (site) => {
      try {
        return await runSite(env, site, trigger);
      } catch {
        return { siteId: site.id, status: 'failed', message: '保存执行记录失败，请重试' };
      }
    }));
    results.push(...batch);
  }
  return { results };
}

export async function runScheduled(env: Env, scheduledTime: number) {
  const scheduledDate = new Date(scheduledTime);
  const hour = localHour(scheduledDate);
  const day = localDay(scheduledDate);
  const sites = await env.DB.prepare(
    "SELECT sites.* FROM sites INNER JOIN users ON users.id = sites.owner_id INNER JOIN user_settings ON user_settings.owner_id = sites.owner_id WHERE users.disabled = 0 AND user_settings.auto_enabled = 1 AND user_settings.daily_hour <= ? AND sites.enabled = 1 AND sites.auto_enabled = 1 AND sites.mode IN ('checkin', 'login') AND sites.credential IS NOT NULL ORDER BY sites.created_at, sites.rowid",
  ).bind(hour).all<SiteRow>();
  for (const site of sites.results) {
    const attempted = await env.DB.prepare("SELECT id FROM runs WHERE owner_id = ? AND site_id = ? AND day = ? AND (trigger = 'scheduled' OR status IN ('success', 'already')) LIMIT 1")
      .bind(site.owner_id ?? 'owner', site.id, day).first();
    if (!attempted) await runSite(env, site, 'scheduled');
  }
  await env.DB.prepare('DELETE FROM auth_attempts WHERE expires_at < ?').bind(Date.now()).run();
}
