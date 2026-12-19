import { Hono } from 'hono';
import { z, ZodError } from 'zod';
import { accountPasswordMatches, createUserSession, encryptCredential, getSessionUser, hashPassword, isConfigured, sessionCookie } from './security';
import { readCheckinConfig, resolveSite, SiteValidationError, supportsPassword } from './sites';
import { checkinConfigSchema } from '../shared/checkin';
import { defaultSites } from '../shared/default-sites';
import { getTokenExpiry } from '../shared/token';
import { getDashboard, getRunHistoryPage, getSettings, getSite } from './store';
import { runCheckins, runScheduled } from './runner';
import { refreshBalances } from './balances';
import { inspectUpstreamModels, ModelInspectionError } from './models';
import type { Env, UserRow } from './types';

const app = new Hono<{ Bindings: Env; Variables: { user: UserRow } }>();
const usernameSchema = z.string().min(3).max(32).regex(/^[a-z0-9_.-]+$/);
const passwordSchema = z.string().min(12).max(128);
const balanceProtocols: Record<string, 'sub2api' | 'omniai' | 'casa' | 'jarvis' | 'newapi'> = {
  'https://xingchiapi.com': 'sub2api',
  'https://sub.omniai.cc': 'omniai',
  'https://apikey.casa': 'casa',
  'https://jarvisai.to': 'jarvis',
  'https://agentrouter.org': 'newapi',
};

function defaultAccountConfig(url: string) {
  return { protocol: balanceProtocols[new URL(url).origin] ?? 'sub2api' };
}

function publicUser(user: Pick<UserRow, 'id' | 'username' | 'role'>) {
  return { id: user.id, username: user.username, role: user.role };
}

function balanceProtocolIdentity(url: string, config: ReturnType<typeof readCheckinConfig>) {
  if (config && Object.keys(config).length !== 1) return JSON.stringify(config);
  const origin = new URL(url).origin;
  if (origin === 'https://jarvisai.to' && (!config || ['sub2api', 'jarvis'].includes(config.protocol))) return 'jarvis';
  if (config) return config.protocol;
  return balanceProtocols[origin] ?? null;
}
const siteSchema = z.object({
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().max(1000),
  mode: z.enum(['checkin', 'login', 'bookmark', 'account']),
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
const modelInspectSchema = z.object({
  baseUrl: z.string().trim().min(1).max(2048),
  apiKey: z.string().min(1).max(4096).refine((value) => !/[\r\n\u0000]/.test(value)),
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
    const user = await getSessionUser(context.env, request);
    if (!user) return context.json({ error: '请先登录管理面板' }, 401);
    const expectedUserId = context.req.header('X-Checkin-User');
    if (expectedUserId && expectedUserId !== user.id) {
      return context.json({ error: '登录账号已在其他页面切换，请重新登录后操作', code: 'ACCOUNT_CHANGED' }, 409);
    }
    context.set('user', user);
  }
  await next();
});

app.get('/api/session', async (context) => {
  const configured = isConfigured(context.env);
  const user = configured ? await getSessionUser(context.env, context.req.raw) : null;
  return context.json({ configured, authenticated: Boolean(user), user: user ? publicUser(user) : null });
});

app.post('/api/models/inspect', async (context) => {
  const { baseUrl, apiKey } = modelInspectSchema.parse(await context.req.json());
  try {
    return context.json({ models: await inspectUpstreamModels(baseUrl, apiKey) });
  } catch (error) {
    if (error instanceof ModelInspectionError) return context.json({ error: error.message }, error.status as 400 | 502);
    return context.json({ error: '模型检测暂时失败，请稍后重试。' }, 502);
  }
});

app.post('/api/session', async (context) => {
  if (!isConfigured(context.env)) return context.json({ error: '请先配置 ADMIN_PASSWORD、SESSION_SECRET 和 ENCRYPTION_KEY' }, 503);
  const { username, password } = z.object({ username: usernameSchema.default('admin'), password: z.string().min(1).max(1000) }).strict().parse(await context.req.json());
  const address = context.req.header('CF-Connecting-IP') ?? 'local';
  const attemptId = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(address)))).map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const now = Date.now();
  const attempt = await context.env.DB.prepare(
    'INSERT INTO auth_attempts(id, attempts, expires_at) VALUES (?, 1, ?) ON CONFLICT(id) DO UPDATE SET attempts = CASE WHEN expires_at <= ? THEN 1 ELSE attempts + 1 END, expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END RETURNING attempts',
  ).bind(attemptId, now + 15 * 60000, now, now).first<{ attempts: number }>();
  if ((attempt?.attempts ?? 100) > 10) return context.json({ error: '登录尝试过于频繁，请 15 分钟后重试' }, 429);
  const user = await context.env.DB.prepare('SELECT * FROM users WHERE username = ?').bind(username).first<UserRow>();
  if (!user || user.disabled || !await accountPasswordMatches(user, password, context.env.ADMIN_PASSWORD)) return context.json({ error: '用户名或密码不正确' }, 401);
  await context.env.DB.prepare('DELETE FROM auth_attempts WHERE id = ?').bind(attemptId).run();
  context.header('Set-Cookie', sessionCookie(context.req.raw, await createUserSession(context.env.SESSION_SECRET, user)));
  return context.json({ authenticated: true, user: publicUser(user) });
});

app.delete('/api/session', async (context) => {
  const expectedUserId = context.req.header('X-Checkin-User');
  if (expectedUserId) {
    const user = await getSessionUser(context.env, context.req.raw);
    if (user && expectedUserId !== user.id) {
      return context.json({ error: '登录账号已在其他页面切换，请重新登录后操作', code: 'ACCOUNT_CHANGED' }, 409);
    }
  }
  context.header('Set-Cookie', sessionCookie(context.req.raw, '', true));
  return context.json({ authenticated: false, user: null });
});

app.get('/api/users', async (context) => {
  if (context.get('user').role !== 'admin') return context.json({ error: '只有管理员可以管理用户' }, 403);
  const rows = await context.env.DB.prepare('SELECT id, username, role, disabled, created_at FROM users ORDER BY created_at, rowid').all<Pick<UserRow, 'id' | 'username' | 'role' | 'disabled' | 'created_at'>>();
  return context.json({ users: rows.results.map((user) => ({ ...publicUser(user), disabled: Boolean(user.disabled), createdAt: user.created_at })) });
});

app.post('/api/users', async (context) => {
  if (context.get('user').role !== 'admin') return context.json({ error: '只有管理员可以管理用户' }, 403);
  const body = z.object({ username: usernameSchema, password: passwordSchema }).strict().parse(await context.req.json());
  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(body.password);
  const createdAt = new Date().toISOString();
  const results = await context.env.DB.batch([
    context.env.DB.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role, disabled, session_version, created_at) VALUES (?, ?, ?, 'member', 0, 0, ?)")
      .bind(id, body.username, passwordHash, createdAt),
    context.env.DB.prepare('INSERT INTO user_settings(owner_id) SELECT id FROM users WHERE id = ?').bind(id),
    ...defaultSites.map((site) => context.env.DB.prepare('INSERT INTO sites(id, owner_id, name, url, mode, adapter, checkin_config, enabled, auto_enabled, created_at) SELECT ?, id, ?, ?, ?, ?, ?, 1, 0, ? FROM users WHERE id = ?')
      .bind(crypto.randomUUID(), site.name, site.url, site.mode, site.adapter, site.checkinConfig ? JSON.stringify(site.checkinConfig) : null, createdAt, id)),
  ]);
  if (!results[0].meta.changes) return context.json({ error: '此用户名已存在' }, 409);
  return context.json({ id }, 201);
});

app.put('/api/users/:id', async (context) => {
  if (context.get('user').role !== 'admin') return context.json({ error: '只有管理员可以管理用户' }, 403);
  const patch = z.object({ disabled: z.boolean().optional(), password: passwordSchema.optional() }).strict()
    .refine((value) => value.disabled !== undefined || value.password !== undefined).parse(await context.req.json());
  const target = await context.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(context.req.param('id')).first<UserRow>();
  if (!target) return context.json({ error: '用户不存在' }, 404);
  if (target.role !== 'member') return context.json({ error: '管理员账号请通过修改自己的密码进行管理' }, 403);
  const disabled = Number(patch.disabled ?? Boolean(target.disabled));
  if (!patch.password && disabled === target.disabled) return context.json({ updated: true });
  const passwordHash = patch.password ? await hashPassword(patch.password) : target.password_hash;
  const result = await context.env.DB.prepare("UPDATE users SET password_hash = ?, disabled = ?, session_version = session_version + 1 WHERE id = ? AND role = 'member' AND session_version = ?")
    .bind(passwordHash, disabled, target.id, target.session_version).run();
  if (!result.meta.changes) return context.json({ error: '用户状态刚刚发生变化，请刷新后重试' }, 409);
  return context.json({ updated: true });
});

app.put('/api/account/password', async (context) => {
  const user = context.get('user');
  const body = z.object({ currentPassword: z.string().min(1).max(1000), newPassword: passwordSchema }).strict().parse(await context.req.json());
  if (!await accountPasswordMatches(user, body.currentPassword, context.env.ADMIN_PASSWORD)) return context.json({ error: '当前密码不正确' }, 400);
  const passwordHash = await hashPassword(body.newPassword);
  const updated = await context.env.DB.prepare('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ? AND password_hash IS ? AND session_version = ? AND disabled = 0 RETURNING *')
    .bind(passwordHash, user.id, user.password_hash, user.session_version).first<UserRow>();
  if (!updated) return context.json({ error: '账号状态刚刚发生变化，请重新登录后修改密码' }, 409);
  context.header('Set-Cookie', sessionCookie(context.req.raw, await createUserSession(context.env.SESSION_SECRET, updated)));
  return context.json({ authenticated: true, user: publicUser(updated) });
});

app.get('/api/dashboard', async (context) => context.json(await getDashboard(context.env, context.get('user').id)));

app.get('/api/runs', async (context) => {
  const query = z.object({ beforeRunId: z.string().trim().min(1).max(100).optional(), limit: z.coerce.number().int().min(1).max(100).default(100) }).strict().parse(context.req.query());
  const page = await getRunHistoryPage(context.env, context.get('user').id, query.limit, query.beforeRunId);
  if (!page) return context.json({ error: '签到记录游标无效，请刷新记录后重试' }, 404);
  return context.json(page);
});

app.post('/api/sites', async (context) => {
  const body = siteSchema.parse(await context.req.json());
  const ownerId = context.get('user').id;
  const count = await context.env.DB.prepare('SELECT COUNT(*) AS count FROM sites WHERE owner_id = ?').bind(ownerId).first<{ count: number }>();
  if ((count?.count ?? 0) >= 50) return context.json({ error: '个人面板最多保存 50 个网站' }, 400);
  const checkinConfig = body.mode === 'bookmark' ? null : body.checkinConfig ?? (body.mode === 'account' ? defaultAccountConfig(body.url) : null);
  const resolved = resolveSite(body.url, body.mode, checkinConfig);
  const id = crypto.randomUUID();
  await context.env.DB.prepare('INSERT INTO sites(id, owner_id, name, url, mode, adapter, checkin_config, enabled, auto_enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, ownerId, body.name, resolved.url, body.mode, resolved.adapter, checkinConfig ? JSON.stringify(checkinConfig) : null, Number(body.enabled ?? true), Number(['checkin', 'login'].includes(body.mode) && (body.autoEnabled ?? false)), new Date().toISOString()).run();
  return context.json({ id }, 201);
});

app.put('/api/sites/:id', async (context) => {
  const ownerId = context.get('user').id;
  const site = await getSite(context.env, context.req.param('id'), ownerId);
  if (!site) return context.json({ error: '网站不存在' }, 404);
  const patch = siteSchema.partial().parse(await context.req.json());
  const body = { name: site.name, url: site.url, mode: site.mode, enabled: Boolean(site.enabled), autoEnabled: Boolean(site.auto_enabled), checkinConfig: readCheckinConfig(site.checkin_config), ...patch };
  const checkinConfig = body.mode === 'bookmark' ? null : body.checkinConfig ?? (body.mode === 'account' ? defaultAccountConfig(body.url) : null);
  const resolved = resolveSite(body.url, body.mode, checkinConfig);
  const serializedConfig = checkinConfig ? JSON.stringify(checkinConfig) : null;
  const accountModeChange = ['checkin', 'account'].includes(body.mode) && ['checkin', 'account'].includes(site.mode);
  const sameBalanceProtocol = accountModeChange && balanceProtocolIdentity(body.url, checkinConfig) === balanceProtocolIdentity(site.url, readCheckinConfig(site.checkin_config));
  const configurationChanged = resolved.url !== site.url || (!sameBalanceProtocol && site.adapter !== resolved.adapter)
    || (!accountModeChange && body.mode !== site.mode) || (!sameBalanceProtocol && serializedConfig !== (site.checkin_config ?? null));
  const clearCredential = configurationChanged || body.mode === 'bookmark';
  let statement: D1PreparedStatement;
  if (clearCredential) {
    statement = context.env.DB.prepare('UPDATE sites SET name = ?, url = ?, mode = ?, adapter = ?, checkin_config = ?, enabled = ?, auto_enabled = ?, credential = NULL, credential_kind = NULL, credential_expires_at = NULL, has_refresh_token = 0, user_id = NULL WHERE id = ? AND owner_id = ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ?')
      .bind(body.name, resolved.url, body.mode, resolved.adapter, serializedConfig, Number(body.enabled), Number(['checkin', 'login'].includes(body.mode) && body.autoEnabled), site.id, ownerId, site.url, site.adapter, site.mode, site.checkin_config ?? null);
  } else {
    statement = context.env.DB.prepare('UPDATE sites SET name = ?, url = ?, mode = ?, adapter = ?, checkin_config = ?, enabled = ?, auto_enabled = ? WHERE id = ? AND owner_id = ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ?')
      .bind(body.name, resolved.url, body.mode, resolved.adapter, serializedConfig, Number(body.enabled), Number(['checkin', 'login'].includes(body.mode) && body.autoEnabled), site.id, ownerId, site.url, site.adapter, site.mode, site.checkin_config ?? null);
  }
  const updated = await statement.run();
  if (!updated.meta.changes) return context.json({ error: '网站配置刚刚发生变化，请刷新后重试' }, 409);
  if (clearCredential) await context.env.DB.prepare('DELETE FROM site_balances WHERE site_id = ? AND owner_id = ?').bind(site.id, ownerId).run();
  return context.json({ id: site.id });
});

app.delete('/api/sites/:id', async (context) => {
  const id = context.req.param('id');
  const ownerId = context.get('user').id;
  if (!await getSite(context.env, id, ownerId)) return context.json({ error: '网站不存在' }, 404);
  const lock = await context.env.DB.prepare('SELECT site_id FROM execution_locks WHERE site_id = ? AND expires_at > ? AND EXISTS (SELECT 1 FROM sites WHERE sites.id = execution_locks.site_id AND owner_id = ?)').bind(id, Date.now(), ownerId).first();
  if (lock) return context.json({ error: '网站正在执行，请完成后再移除' }, 409);
  await context.env.DB.prepare('DELETE FROM sites WHERE id = ? AND owner_id = ?').bind(id, ownerId).run();
  await context.env.DB.prepare('DELETE FROM site_balances WHERE site_id = ? AND owner_id = ?').bind(id, ownerId).run();
  return context.json({ removed: true });
});

app.put('/api/sites/:id/credentials', async (context) => {
  const ownerId = context.get('user').id;
  const site = await getSite(context.env, context.req.param('id'), ownerId);
  if (!site) return context.json({ error: '网站不存在' }, 404);
  if (site.mode === 'bookmark') return context.json({ error: '仅记录网址的网站无需签到凭证' }, 400);
  const body = credentialSchema.parse(await context.req.json());
  const checkinConfig = readCheckinConfig(site.checkin_config);
  const bearerRequired = site.adapter === 'sub2api' || ['sub2api', 'omniai', 'casa', 'jarvis'].includes(checkinConfig?.protocol ?? '');
  const passwordAllowed = supportsPassword(site);
  if (bearerRequired && body.kind !== 'bearer' && body.kind !== 'password') return context.json({ error: '此网站需要 Bearer 登录令牌或账号密码' }, 400);
  if (site.adapter === 'agentrouter' && body.kind !== 'password') return context.json({ error: '此网站需要使用账号和密码重新登录' }, 400);
  if (body.kind === 'password' && (!body.username || !body.password || !passwordAllowed)) return context.json({ error: '请完整填写支持站点的账号和密码' }, 400);
  if (body.kind === 'bearer' && !body.value) return context.json({ error: '请输入登录令牌' }, 400);
  if (body.kind === 'cookie' && !body.value) return context.json({ error: '请输入登录凭证' }, 400);
  if (/[\r\n]/.test(body.value)) return context.json({ error: '凭证不能含有换行' }, 400);
  body.value = body.kind === 'bearer' ? body.value.replace(/^Bearer(?:\s+|$)/i, '').trim() : body.value;
  if (body.kind !== 'password' && !body.value) return context.json({ error: '请输入登录凭证' }, 400);
  if (body.userId && !/^\d+$/.test(body.userId)) return context.json({ error: '用户 ID 需要填写数字' }, 400);
  if (body.refreshToken && (!bearerRequired || body.kind !== 'bearer')) return context.json({ error: '当前授权方式不支持刷新令牌' }, 400);
  const encrypted = await encryptCredential(body, site.id, context.env.ENCRYPTION_KEY);
  const expiresAt = body.kind === 'password' ? null : getTokenExpiry(body.value);
  const updated = await context.env.DB.prepare('UPDATE sites SET credential = ?, credential_kind = ?, credential_expires_at = ?, has_refresh_token = ?, user_id = ? WHERE id = ? AND owner_id = ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ?')
    .bind(encrypted, body.kind, expiresAt, Number(Boolean(body.refreshToken)), body.userId || null, site.id, ownerId, site.url, site.adapter, site.mode, site.checkin_config ?? null).run();
  if (!updated.meta.changes) return context.json({ error: '网站配置刚刚发生变化，请刷新后重新保存凭据' }, 409);
  await context.env.DB.prepare('DELETE FROM site_balances WHERE site_id = ? AND owner_id = ?').bind(site.id, ownerId).run();
  return context.json({ saved: true });
});

app.delete('/api/sites/:id/credentials', async (context) => {
  const ownerId = context.get('user').id;
  const site = await getSite(context.env, context.req.param('id'), ownerId);
  if (!site) return context.json({ error: '网站不存在' }, 404);
  const updated = await context.env.DB.prepare('UPDATE sites SET credential = NULL, credential_kind = NULL, credential_expires_at = NULL, has_refresh_token = 0, user_id = NULL, auto_enabled = 0 WHERE id = ? AND owner_id = ? AND url = ? AND adapter = ? AND mode = ? AND checkin_config IS ? AND credential IS ?')
    .bind(site.id, ownerId, site.url, site.adapter, site.mode, site.checkin_config ?? null, site.credential).run();
  if (!updated.meta.changes) return context.json({ error: '网站配置或凭据刚刚发生变化，请刷新后确认是否清除' }, 409);
  await context.env.DB.prepare('DELETE FROM site_balances WHERE site_id = ? AND owner_id = ?').bind(site.id, ownerId).run();
  return context.json({ removed: true });
});

app.post('/api/checkin', async (context) => {
  const { siteIds } = z.object({ siteIds: z.array(z.string().max(100)).min(1).max(50).optional() }).strict().parse(await context.req.json());
  const ownerId = context.get('user').id;
  if (siteIds) {
    const uniqueIds = [...new Set(siteIds)];
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const owned = await context.env.DB.prepare(`SELECT id FROM sites WHERE owner_id = ? AND id IN (${placeholders})`).bind(ownerId, ...uniqueIds).all<{ id: string }>();
    if (owned.results.length !== uniqueIds.length) return context.json({ error: '网站不存在' }, 404);
  }
  return context.json(await runCheckins(context.env, 'manual', siteIds, ownerId));
});

app.post('/api/balances', async (context) => {
  const { siteIds } = z.object({ siteIds: z.array(z.string().max(100)).min(1).max(50).optional() }).strict().parse(await context.req.json());
  const ownerId = context.get('user').id;
  if (siteIds) {
    const uniqueIds = [...new Set(siteIds)];
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const owned = await context.env.DB.prepare(`SELECT id FROM sites WHERE owner_id = ? AND id IN (${placeholders})`).bind(ownerId, ...uniqueIds).all<{ id: string }>();
    if (owned.results.length !== uniqueIds.length) return context.json({ error: '网站不存在' }, 404);
  }
  return context.json(await refreshBalances(context.env, siteIds, ownerId));
});

app.put('/api/settings', async (context) => {
  const patch = z.object({ autoEnabled: z.boolean().optional(), dailyHour: z.number().int().min(0).max(23).optional() }).strict().parse(await context.req.json());
  const ownerId = context.get('user').id;
  const current = await getSettings(context.env, ownerId);
  await context.env.DB.prepare('UPDATE user_settings SET auto_enabled = ?, daily_hour = ? WHERE owner_id = ?')
    .bind(Number(patch.autoEnabled ?? current.autoEnabled), patch.dailyHour ?? current.dailyHour, ownerId).run();
  return context.json(await getSettings(context.env, ownerId));
});

app.notFound((context) => context.json({ error: '接口不存在' }, 404));
app.onError((error, context) => {
  if (error instanceof ModelInspectionError) return context.json({ error: error.message }, error.status as 400 | 502);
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
