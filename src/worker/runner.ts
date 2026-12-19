import { decryptCredential } from './security';
import { createCheckinSession } from './adapters';
import { getSite, presentBalanceBefore, saveRotatedCredential } from './store';
import { localDay, localHour, supportsBalance } from './sites';
import { matchesCheckinTarget, runBalance } from './balances';
import { hasLoginChallenge } from '../shared/checkin';
import type { BalanceSnapshot, CheckinResult, Credential, Env, RunRow, SiteRow } from './types';

type Trigger = 'manual' | 'scheduled';
type SiteResult = { siteId: string; status: string; message: string; balanceBefore?: BalanceSnapshot | null };

export async function runSite(
  env: Env,
  site: SiteRow,
  trigger: Trigger,
  execute?: (site: SiteRow, credential: Credential) => Promise<CheckinResult>,
  scheduledTime?: number,
): Promise<SiteResult> {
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
  try {
    let fresh = await getSite(env, site.id, ownerId);
    if (!fresh || !fresh.enabled || !['checkin', 'login'].includes(fresh.mode)) return { siteId: site.id, status: 'failed', message: '此网站已停用或未启用签到' };
    const executionDate = new Date(scheduledTime ?? now);
    const day = localDay(executionDate);
    if (trigger === 'scheduled') {
      if (day !== localDay(new Date(now))) return { siteId: site.id, status: 'already', message: '签到日期已过，已跳过旧计划' };
      const settings = await env.DB.prepare('SELECT users.disabled, user_settings.auto_enabled, user_settings.daily_hour FROM users INNER JOIN user_settings ON user_settings.owner_id = users.id WHERE users.id = ?')
        .bind(ownerId).first<{ disabled: number; auto_enabled: number; daily_hour: number }>();
      if (!settings || settings.disabled || !settings.auto_enabled || !fresh.auto_enabled || !fresh.credential || settings.daily_hour > localHour(executionDate)) {
        return { siteId: site.id, status: 'failed', message: '此网站当前未启用自动签到' };
      }
    }
    const done = await env.DB.prepare('SELECT site_id, balance_before_value, balance_before_currency, balance_before_checked_at FROM runs WHERE owner_id = ? AND site_id = ? AND day = ? AND status IN (?, ?) ORDER BY started_at DESC, rowid DESC LIMIT 1')
      .bind(ownerId, site.id, day, 'success', 'already').first<RunRow>();
    if (done) {
      return { siteId: site.id, status: 'already', message: '今天已完成，已跳过重复请求', balanceBefore: presentBalanceBefore(done) };
    }

    if (trigger === 'scheduled') {
      if (fresh.credential_kind === 'password' && supportsBalance(fresh)) {
        const lastBalance = await env.DB.prepare('SELECT status, message FROM site_balances WHERE site_id = ? AND owner_id = ?')
          .bind(site.id, ownerId).first<{ status: string; message: string }>();
        if (hasLoginChallenge(lastBalance)) {
          return { siteId: site.id, status: 'needs_action', message: '密码登录需要验证，请改用令牌或在网站卡片重新验证' };
        }
      }
      const latest = await env.DB.prepare("SELECT status, COALESCE(finished_at, started_at) AS attempted_at, COUNT(*) OVER() AS attempt_count FROM runs WHERE owner_id = ? AND site_id = ? AND day = ? AND trigger = 'scheduled' ORDER BY started_at DESC, rowid DESC LIMIT 1")
        .bind(ownerId, site.id, day).first<{ status: string; attempted_at: string; attempt_count: number }>();
      if (latest && ['needs_auth', 'needs_action'].includes(latest.status)) {
        return { siteId: site.id, status: latest.status, message: '需要更新凭证或处理网站验证，已停止自动重试' };
      }
      if (latest && (latest.attempt_count ?? 0) >= 3) return { siteId: site.id, status: 'failed', message: '今天的自动签到已达到三次尝试上限' };
      if (latest && (now - Date.parse(latest.attempted_at) < 60 * 60 * 1000 || !['failed', 'running'].includes(latest.status))) {
        return { siteId: site.id, status: 'failed', message: '距离上次自动签到不足一小时，稍后再试' };
      }
    }

    const session = createCheckinSession();
    const checkin = { token, site: fresh };
    const captureBalance = !execute && supportsBalance(fresh);
    let snapshot: BalanceSnapshot | null = null;
    if (captureBalance) {
      // A failed query must never fall back to the previous cached balance.
      snapshot = await runBalance(env, site.id, ownerId, session.queryBalance, checkin).catch(() => ({
        siteId: site.id, value: null, currency: null, status: 'failed' as const,
        message: '签到前余额未能获取', checkedAt: new Date().toISOString(),
      }));
      const updatedSite = await env.DB.prepare(
        'SELECT sites.* FROM sites INNER JOIN execution_locks ON execution_locks.site_id = sites.id INNER JOIN users ON users.id = sites.owner_id '
        + 'WHERE sites.id = ? AND sites.owner_id = ? AND users.disabled = 0 AND execution_locks.token = ? AND execution_locks.expires_at > ? '
        + 'AND (? = 0 OR (sites.auto_enabled = 1 AND EXISTS (SELECT 1 FROM user_settings WHERE owner_id = sites.owner_id AND auto_enabled = 1 AND daily_hour <= ?)))',
      ).bind(site.id, ownerId, token, Date.now(), Number(trigger === 'scheduled'), localHour(executionDate)).first<SiteRow>();
      if (!updatedSite?.enabled || !matchesCheckinTarget(updatedSite, checkin.site)) {
        return { siteId: site.id, status: 'needs_action', message: '网站配置、凭据或执行状态已变化，本次未签到，请刷新后确认' };
      }
      fresh = updatedSite;
    }

    const balanceBefore = presentBalanceBefore({
      site_id: site.id, balance_before_value: snapshot?.value, balance_before_currency: snapshot?.currency, balance_before_checked_at: snapshot?.checkedAt,
    });
    await env.DB.prepare('INSERT INTO runs(id, owner_id, site_id, site_name, trigger, status, message, started_at, day, balance_before_value, balance_before_currency, balance_before_checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(runId, ownerId, site.id, fresh.name, trigger, 'running', '正在执行签到', new Date(now).toISOString(), day, balanceBefore?.value ?? null, balanceBefore?.currency ?? null, balanceBefore?.checkedAt ?? null).run();
    started = true;
    let result: CheckinResult;
    if (!fresh.credential) {
      result = { status: 'needs_auth', message: '请先配置此网站的签到凭证' };
    } else {
      try {
        const credential = await decryptCredential(fresh.credential, site.id, env.ENCRYPTION_KEY);
        result = await (execute ?? session.executeAdapter)(fresh, credential);
        if (result.credential && JSON.stringify(result.credential) !== JSON.stringify(credential)) {
          const ciphertext = await saveRotatedCredential(env, fresh, result.credential, token);
          if (ciphertext) checkin.site = { ...fresh, credential: ciphertext };
        }
      } catch {
        result = { status: 'failed', message: '执行失败，请检查网络和凭证配置后重试' };
      }
    }
    await env.DB.prepare('UPDATE runs SET status = ?, message = ?, finished_at = ? WHERE id = ? AND owner_id = ?')
      .bind(result.status, result.message, new Date(Date.now()).toISOString(), runId, ownerId).run();
    if (captureBalance && ['success', 'already'].includes(result.status)) {
      await runBalance(env, site.id, ownerId, session.queryBalance, checkin).catch(() => undefined);
    }
    return { siteId: site.id, status: result.status, message: result.message, balanceBefore };
  } catch (error) {
    if (started) {
      await env.DB.prepare('UPDATE runs SET status = ?, message = ?, finished_at = ? WHERE id = ? AND owner_id = ?')
        .bind('failed', '执行中断，请重试', new Date(Date.now()).toISOString(), runId, ownerId).run().catch(() => undefined);
    }
    throw error;
  } finally {
    await env.DB.prepare('DELETE FROM execution_locks WHERE site_id = ? AND token = ?').bind(site.id, token).run();
  }
}

export async function runCheckins(env: Env, trigger: Trigger, ids?: string[], ownerId = 'owner') {
  const sites = await env.DB.prepare("SELECT * FROM sites WHERE owner_id = ? AND enabled = 1 AND mode IN ('checkin', 'login') ORDER BY created_at, rowid").bind(ownerId).all<SiteRow>();
  const selected = sites.results.filter((site) => (!ids || ids.includes(site.id)) && (trigger !== 'scheduled' || Boolean(site.auto_enabled)));
  const results: SiteResult[] = [];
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
  const sites = await env.DB.prepare(
    "SELECT sites.* FROM sites INNER JOIN users ON users.id = sites.owner_id INNER JOIN user_settings ON user_settings.owner_id = sites.owner_id WHERE users.disabled = 0 AND user_settings.auto_enabled = 1 AND user_settings.daily_hour <= ? AND sites.enabled = 1 AND sites.auto_enabled = 1 AND sites.mode IN ('checkin', 'login') AND sites.credential IS NOT NULL ORDER BY sites.created_at, sites.rowid",
  ).bind(hour).all<SiteRow>();
  for (const site of sites.results) {
    try {
      await runSite(env, site, 'scheduled', undefined, scheduledTime);
    } catch {
      // runSite records interrupted executions before releasing its lock.
    }
  }
  await env.DB.prepare('DELETE FROM auth_attempts WHERE expires_at < ?').bind(Date.now()).run();
}
