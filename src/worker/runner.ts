import { decryptCredential, encryptCredential } from './security';
import { executeAdapter } from './adapters';
import { getSettings, getSite } from './store';
import { localDay, localHour } from './sites';
import type { CheckinResult, Credential, Env, SiteRow } from './types';

type Trigger = 'manual' | 'scheduled';

export async function runSite(
  env: Env,
  site: SiteRow,
  trigger: Trigger,
  execute: (site: SiteRow, credential: Credential) => Promise<CheckinResult> = (target, credential) => executeAdapter(target, credential),
): Promise<{ siteId: string; status: string; message: string }> {
  const token = crypto.randomUUID();
  const now = Date.now();
  const lock = await env.DB.prepare(
    'INSERT INTO execution_locks(site_id, token, expires_at) VALUES (?, ?, ?) ON CONFLICT(site_id) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at WHERE execution_locks.expires_at <= ?',
  ).bind(site.id, token, now + 120000, now).run();
  if (!lock.meta.changes) return { siteId: site.id, status: 'running', message: '此网站正在执行，请稍候' };

  const runId = crypto.randomUUID();
  let started = false;
  try {
    const fresh = await getSite(env, site.id);
    if (!fresh || !fresh.enabled || fresh.mode === 'bookmark') return { siteId: site.id, status: 'failed', message: '此网站已停用或仅记录网址' };
    const day = localDay();
    const done = await env.DB.prepare('SELECT id FROM runs WHERE site_id = ? AND day = ? AND status IN (?, ?) LIMIT 1')
      .bind(site.id, day, 'success', 'already').first();
    if (done) return { siteId: site.id, status: 'already', message: '今天已完成，已跳过重复请求' };

    await env.DB.prepare('INSERT INTO runs(id, site_id, site_name, trigger, status, message, started_at, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(runId, site.id, fresh.name, trigger, 'running', '正在执行签到', new Date().toISOString(), day).run();
    started = true;
    let result: CheckinResult;
    if (!fresh.credential) {
      result = { status: 'needs_auth', message: '请先配置此网站的签到凭证' };
    } else {
      try {
        const credential = await decryptCredential(fresh.credential, site.id, env.ENCRYPTION_KEY);
        result = await execute(fresh, credential);
        if (result.credential && JSON.stringify(result.credential) !== JSON.stringify(credential)) {
          const ciphertext = await encryptCredential(result.credential, site.id, env.ENCRYPTION_KEY);
          await env.DB.prepare('UPDATE sites SET credential = ?, credential_kind = ?, has_refresh_token = ?, user_id = ? WHERE id = ? AND credential = ? AND url = ? AND adapter = ? AND checkin_config IS ?')
            .bind(ciphertext, result.credential.kind, Number(Boolean(result.credential.refreshToken)), result.credential.userId ?? null, site.id, fresh.credential, fresh.url, fresh.adapter, fresh.checkin_config ?? null).run();
        }
      } catch {
        result = { status: 'failed', message: '执行失败，请检查网络和凭证配置后重试' };
      }
    }
    await env.DB.prepare('UPDATE runs SET status = ?, message = ?, finished_at = ? WHERE id = ?')
      .bind(result.status, result.message, new Date().toISOString(), runId).run();
    return { siteId: site.id, status: result.status, message: result.message };
  } catch (error) {
    if (started) {
      await env.DB.prepare('UPDATE runs SET status = ?, message = ?, finished_at = ? WHERE id = ?')
        .bind('failed', '执行中断，请重试', new Date().toISOString(), runId).run().catch(() => undefined);
    }
    throw error;
  } finally {
    await env.DB.prepare('DELETE FROM execution_locks WHERE site_id = ? AND token = ?').bind(site.id, token).run();
  }
}

export async function runCheckins(env: Env, trigger: Trigger, ids?: string[]) {
  const sites = await env.DB.prepare("SELECT * FROM sites WHERE enabled = 1 AND mode != 'bookmark' ORDER BY created_at, rowid").all<SiteRow>();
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
  const settings = await getSettings(env);
  if (!settings.autoEnabled || localHour(new Date(scheduledTime)) < settings.dailyHour) return;
  const day = localDay(new Date(scheduledTime));
  const sites = await env.DB.prepare("SELECT * FROM sites WHERE enabled = 1 AND auto_enabled = 1 AND mode != 'bookmark' AND credential IS NOT NULL").all<SiteRow>();
  for (const site of sites.results) {
    const attempted = await env.DB.prepare("SELECT id FROM runs WHERE site_id = ? AND day = ? AND (trigger = 'scheduled' OR status IN ('success', 'already')) LIMIT 1").bind(site.id, day).first();
    if (!attempted) await runSite(env, site, 'scheduled');
  }
  await env.DB.prepare('DELETE FROM auth_attempts WHERE expires_at < ?').bind(Date.now()).run();
}
