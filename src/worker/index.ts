import { Hono } from 'hono';
import { z, ZodError } from 'zod';
import { createSession, encryptCredential, isConfigured, passwordMatches, readSession, sessionCookie, verifySession } from './security';
import { readCheckinConfig, resolveSite, SiteValidationError } from './sites';
import { checkinConfigSchema } from '../shared/checkin';
import { getDashboard, getSettings, getSite } from './store';
import { runCheckins, runScheduled } from './runner';
import type { Env } from './types';

const app = new Hono<{ Bindings: Env }>();
const siteSchema = z.object({
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().max(1000),
  mode: z.enum(['checkin', 'login', 'bookmark']),
  enabled: z.boolean().optional(),
  autoEnabled: z.boolean().optional(),
  checkinConfig: checkinConfigSchema.nullable().optional(),
}).strict();
const credentialSchema = z.object({
  kind: z.enum(['bearer', 'cookie', 'password']),
  value: z.string().trim().max(16000).default(''),
  refreshToken: z.string().trim().max(16000).optional(),
  userId: z.string().trim().max(32).optional(),
  username: z.string().trim().max(200).optional(),
  password: z.string().max(1000).optional(),
}).strict();

app.use('/api/*', async (context, next) => {
  context.header('Cache-Control', 'no-store');
  context.header('X-Content-Type-Options', 'nosniff');
  const request = context.req.raw;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const origin = request.headers.get('Origin');
    if (origin !== new URL(request.url).origin) return context.json({ error: '请求来源无效，请从本站面板操作' }, 403);
    if (Number(request.headers.get('Content-Length')) > 40000) return context.json({ error: '请求内容过大' }, 413);
  }
  if (context.req.path !== '/api/session') {
    if (!isConfigured(context.env)) return context.json({ error: '请先配置服务端 Secrets' }, 503);
    if (!await verifySession(readSession(request), context.env.SESSION_SECRET)) return context.json({ error: '请先登录管理面板' }, 401);
  }
  await next();
});

app.get('/api/session', async (context) => {
  const configured = isConfigured(context.env);
  return context.json({ configured, authenticated: configured && await verifySession(readSession(context.req.raw), context.env.SESSION_SECRET) });
});

app.post('/api/session', async (context) => {
  if (!isConfigured(context.env)) return context.json({ error: '请先配置 ADMIN_PASSWORD、SESSION_SECRET 和 ENCRYPTION_KEY' }, 503);
  const { password } = z.object({ password: z.string().max(1000) }).parse(await context.req.json());
  const address = context.req.header('CF-Connecting-IP') ?? 'local';
  const attemptId = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(address)))).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const now = Date.now();
  const attempt = await context.env.DB.prepare(
    'INSERT INTO auth_attempts(id, attempts, expires_at) VALUES (?, 1, ?) ON CONFLICT(id) DO UPDATE SET attempts = CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END, expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END RETURNING attempts',
  ).bind(attemptId, now + 15 * 60000, now, now).first<{ attempts: number }>();
  if ((attempt?.attempts ?? 100) > 10) return context.json({ error: '登录尝试过于频繁，请 15 分钟后重试' }, 429);
  if (!await passwordMatches(password, context.env.ADMIN_PASSWORD)) return context.json({ error: '管理员密码不正确' }, 401);
  await context.env.DB.prepare('DELETE FROM auth_attempts WHERE id = ?').bind(attemptId).run();
  context.header('Set-Cookie', sessionCookie(context.req.raw, await createSession(context.env.SESSION_SECRET)));
  return context.json({ authenticated: true });
});

app.delete('/api/session', (context) => {
  context.header('Set-Cookie', sessionCookie(context.req.raw, '', true));
  return context.json({ authenticated: false });
});

app.get('/api/dashboard', async (context) => context.json(await getDashboard(context.env)));

app.post('/api/sites', async (context) => {
  const body = siteSchema.parse(await context.req.json());
  const count = await context.env.DB.prepare('SELECT COUNT(*) AS count FROM sites').first<{ count: number }>();
  if ((count?.count ?? 0) >= 50) return context.json({ error: '个人面板最多保存 50 个网站' }, 400);
  const checkinConfig = body.mode === 'bookmark' ? null : body.checkinConfig ?? null;
  const resolved = resolveSite(body.url, body.mode, checkinConfig);
  const id = crypto.randomUUID();
  await context.env.DB.prepare('INSERT INTO sites(id, name, url, mode, adapter, checkin_config, enabled, auto_enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, body.name, resolved.url, body.mode, resolved.adapter, checkinConfig ? JSON.stringify(checkinConfig) : null, Number(body.enabled ?? true), Number(body.mode !== 'bookmark' && (body.autoEnabled ?? false)), new Date().toISOString()).run();
  return context.json({ id }, 201);
});

app.put('/api/sites/:id', async (context) => {
  const site = await getSite(context.env, context.req.param('id'));
  if (!site) return context.json({ error: '网站不存在' }, 404);
  const patch = siteSchema.partial().parse(await context.req.json());
  const body = { name: site.name, url: site.url, mode: site.mode, enabled: Boolean(site.enabled), autoEnabled: Boolean(site.auto_enabled), checkinConfig: readCheckinConfig(site.checkin_config), ...patch };
  const checkinConfig = body.mode === 'bookmark' ? null : body.checkinConfig ?? null;
  const resolved = resolveSite(body.url, body.mode, checkinConfig);
  const serializedConfig = checkinConfig ? JSON.stringify(checkinConfig) : null;
  const configurationChanged = resolved.url !== site.url || site.adapter !== resolved.adapter || body.mode !== site.mode || serializedConfig !== (site.checkin_config ?? null);
  const clearCredential = configurationChanged || body.mode === 'bookmark';
  let statement: D1PreparedStatement;
  if (clearCredential) {
    statement = context.env.DB.prepare('UPDATE sites SET name = ?, url = ?, mode = ?, adapter = ?, checkin_config = ?, enabled = ?, auto_enabled = ?, credential = NULL, credential_kind = NULL, has_refresh_token = 0, user_id = NULL WHERE id = ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ?')
      .bind(body.name, resolved.url, body.mode, resolved.adapter, serializedConfig, Number(body.enabled), Number(body.mode !== 'bookmark' && body.autoEnabled), site.id, site.url, site.adapter, site.mode, site.checkin_config ?? null);
  } else {
    statement = context.env.DB.prepare('UPDATE sites SET name = ?, url = ?, mode = ?, adapter = ?, checkin_config = ?, enabled = ?, auto_enabled = ? WHERE id = ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ?')
      .bind(body.name, resolved.url, body.mode, resolved.adapter, serializedConfig, Number(body.enabled), Number(body.autoEnabled), site.id, site.url, site.adapter, site.mode, site.checkin_config ?? null);
  }
  const updated = await statement.run();
  if (!updated.meta.changes) return context.json({ error: '网站配置刚刚发生变化，请刷新后重试' }, 409);
  return context.json({ id: site.id });
});

app.delete('/api/sites/:id', async (context) => {
  const id = context.req.param('id');
  if (!await getSite(context.env, id)) return context.json({ error: '网站不存在' }, 404);
  const lock = await context.env.DB.prepare('SELECT site_id FROM execution_locks WHERE site_id = ? AND expires_at > ?').bind(id, Date.now()).first();
  if (lock) return context.json({ error: '网站正在执行，请完成后再移除' }, 409);
  await context.env.DB.prepare('DELETE FROM sites WHERE id = ?').bind(id).run();
  return context.json({ removed: true });
});

app.put('/api/sites/:id/credentials', async (context) => {
  const site = await getSite(context.env, context.req.param('id'));
  if (!site) return context.json({ error: '网站不存在' }, 404);
  if (site.mode === 'bookmark') return context.json({ error: '仅记录网址的网站无需签到凭证' }, 400);
  const body = credentialSchema.parse(await context.req.json());
  const checkinConfig = readCheckinConfig(site.checkin_config);
  const bearerRequired = site.adapter === 'sub2api' || ['sub2api', 'omniai', 'casa'].includes(checkinConfig?.protocol ?? '');
  if (bearerRequired && (body.kind !== 'bearer' || !body.value)) return context.json({ error: '此网站需要管理后台的 Bearer 登录令牌' }, 400);
  if (site.adapter === 'agentrouter' && body.kind !== 'password') return context.json({ error: '此网站需要使用账号和密码重新登录' }, 400);
  if (body.kind === 'password' && (!body.username || !body.password || site.adapter !== 'agentrouter')) return context.json({ error: '请完整填写 AgentRouter 的账号和密码' }, 400);
  if (body.kind !== 'password' && !body.value) return context.json({ error: '请输入登录凭证' }, 400);
  if (/[\r\n]/.test(body.value)) return context.json({ error: '凭证不能含有换行' }, 400);
  body.value = body.kind === 'bearer' ? body.value.replace(/^Bearer(?:\s+|$)/i, '').trim() : body.value;
  if (body.kind !== 'password' && !body.value) return context.json({ error: '请输入登录凭证' }, 400);
  if (body.userId && !/^\d+$/.test(body.userId)) return context.json({ error: '用户 ID 需要填写数字' }, 400);
  if (body.refreshToken && !bearerRequired) return context.json({ error: '当前签到类型不支持刷新令牌' }, 400);
  const encrypted = await encryptCredential(body, site.id, context.env.ENCRYPTION_KEY);
  const updated = await context.env.DB.prepare('UPDATE sites SET credential = ?, credential_kind = ?, has_refresh_token = ?, user_id = ? WHERE id = ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ?')
    .bind(encrypted, body.kind, Number(Boolean(body.refreshToken)), body.userId || null, site.id, site.url, site.adapter, site.mode, site.checkin_config ?? null).run();
  if (!updated.meta.changes) return context.json({ error: '网站配置刚刚发生变化，请刷新后重新保存凭据' }, 409);
  return context.json({ saved: true });
});

app.delete('/api/sites/:id/credentials', async (context) => {
  const site = await getSite(context.env, context.req.param('id'));
  if (!site) return context.json({ error: '网站不存在' }, 404);
  const updated = await context.env.DB.prepare('UPDATE sites SET credential = NULL, credential_kind = NULL, has_refresh_token = 0, user_id = NULL, auto_enabled = 0 WHERE id = ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ? AND credential IS ?')
    .bind(site.id, site.url, site.adapter, site.mode, site.checkin_config ?? null, site.credential).run();
  if (!updated.meta.changes) return context.json({ error: '网站配置或凭据刚刚发生变化，请刷新后确认是否清除' }, 409);
  return context.json({ removed: true });
});

app.post('/api/checkin', async (context) => {
  const { siteIds } = z.object({ siteIds: z.array(z.string().max(100)).min(1).max(50).optional() }).strict().parse(await context.req.json());
  return context.json(await runCheckins(context.env, 'manual', siteIds));
});

app.put('/api/settings', async (context) => {
  const patch = z.object({ autoEnabled: z.boolean().optional(), dailyHour: z.number().int().min(0).max(23).optional() }).strict().parse(await context.req.json());
  const current = await getSettings(context.env);
  await context.env.DB.prepare('UPDATE settings SET auto_enabled = ?, daily_hour = ? WHERE id = 1')
    .bind(Number(patch.autoEnabled ?? current.autoEnabled), patch.dailyHour ?? current.dailyHour).run();
  return context.json(await getSettings(context.env));
});

app.notFound((context) => context.json({ error: '接口不存在' }, 404));
app.onError((error, context) => {
  if (error instanceof SiteValidationError) return context.json({ error: error.message }, 400);
  if (error instanceof ZodError) return context.json({ error: '输入格式无效，请检查填写内容' }, 400);
  if (error instanceof SyntaxError || error instanceof TypeError) return context.json({ error: '请求格式无效，请检查填写内容' }, 400);
  if (error.message.startsWith('该网站') || error.message.startsWith('请使用')) return context.json({ error: error.message }, 400);
  return context.json({ error: '服务暂时不可用，请确认数据库迁移和 Secrets 配置' }, 500);
});

export default {
  fetch(request: Request, env: Env, context: ExecutionContext) {
    if (new URL(request.url).pathname.startsWith('/api/')) return app.fetch(request, env, context);
    return env.ASSETS.fetch(request);
  },
  scheduled(controller: ScheduledController, env: Env, context: ExecutionContext) {
    if (isConfigured(env)) context.waitUntil(runScheduled(env, controller.scheduledTime));
  },
};
