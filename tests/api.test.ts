import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, mock, test } from 'node:test';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { decryptCredential, encryptCredential } from '../src/worker/security.ts';
import { runCheckins, runScheduled, runSite } from '../src/worker/runner.ts';
import { localDay } from '../src/worker/sites.ts';
import type { Env, SiteRow } from '../src/worker/types.ts';
import worker from '../src/worker/index.ts';

let runtime: Miniflare;
let cookie = '';
const password = 'integration-admin-password';
const origin = 'http://localhost';

before(async () => {
  const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
  const bundle = await build({ entryPoints: ['src/worker/index.ts'], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags ?? [],
    d1Databases: ['DB', 'LEGACY_DB'],
    bindings: { ADMIN_PASSWORD: password, SESSION_SECRET: 's'.repeat(40), ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') },
  }));
  const database = await runtime.getD1Database('DB');
  const migrations = (await readdir('migrations')).filter((name) => name.endsWith('.sql')).sort();
  for (const name of migrations) {
    const migration = await readFile(`migrations/${name}`, 'utf8');
    await database.batch(migration.split(';').map((sql) => sql.trim()).filter(Boolean).map((sql) => database.prepare(sql)));
  }
});

after(async () => { await runtime?.dispose(); });

function request(path: string, method = 'GET', body?: unknown, session = cookie, requestOrigin = origin) {
  return runtime.dispatchFetch(`${origin}${path}`, {
    method,
    headers: { Cookie: session, Origin: requestOrigin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('unauthenticated access is rejected and mutations require same origin', async () => {
  assert.equal((await request('/api/dashboard')).status, 401);
  assert.equal((await request('/api/runs', 'GET', undefined, '')).status, 401);
  assert.equal((await request('/api/session', 'POST', { password }, '', 'https://evil.example')).status, 403);
  assert.equal((await request('/api/session', 'POST', { password: 'wrong' })).status, 401);
  const login = await request('/api/session', 'POST', { password });
  assert.equal(login.status, 200);
  const sessionHeader = login.headers.get('Set-Cookie')!;
  assert.match(sessionHeader, /HttpOnly/);
  assert.match(sessionHeader, /SameSite=Strict/);
  cookie = sessionHeader.split(';')[0];
  assert.deepEqual(await (await request('/api/session')).json(), { configured: true, authenticated: true, user: { id: 'owner', username: 'admin', role: 'admin' } });
});

test('model inspection is authenticated, same-origin, and validates the request before any upstream call', async () => {
  assert.equal((await request('/api/models/inspect', 'POST', { baseUrl: 'https://api.provider.example/v1', apiKey: 'secret' }, '')).status, 401);
  assert.equal((await request('/api/models/inspect', 'POST', { baseUrl: 'https://api.provider.example/v1', apiKey: 'secret' }, cookie, 'https://evil.example')).status, 403);
  const invalid = await request('/api/models/inspect', 'POST', { baseUrl: 'http://127.0.0.1', apiKey: 'secret' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('Cache-Control'), 'no-store');
  assert.doesNotMatch(await invalid.text(), /secret/);
});

test('initial dashboard contains nine default sites and no credential material', async () => {
  const response = await request('/api/dashboard');
  assert.equal(response.status, 200);
  const dashboard: any = await response.json();
  assert.equal(dashboard.sites.length, 9);
  assert.equal(dashboard.sites.filter((site: any) => site.mode === 'bookmark').length, 5);
  assert.equal(dashboard.settings.autoEnabled, false);
  assert.equal(dashboard.settings.timeZone, 'Asia/Shanghai');
  assert.ok(dashboard.sites.every((site: any) => site.status === 'idle' && !site.credentialConfigured && !('credential' in site)));
});

test('dashboard history cursor loads older runs without gaps or cross-page duplicates', async () => {
  const database = await runtime.getD1Database('DB');
  const testRuns = Array.from({ length: 205 }, (_, index) => ({
    id: `history-page-${String(index).padStart(3, '0')}`,
    startedAt: new Date(Date.UTC(2040, 0, 1, 0, 0, index)).toISOString(),
  }));
  try {
    for (let index = 0; index < testRuns.length; index += 50) {
      await database.batch(testRuns.slice(index, index + 50).map((run) => database.prepare('INSERT INTO runs(id, owner_id, site_id, site_name, trigger, status, message, started_at, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(run.id, 'owner', 'xingchi', '历史分页测试', 'manual', 'success', '签到成功', run.startedAt, '2040-01-01')));
    }
    const dashboard: any = await (await request('/api/dashboard')).json();
    assert.equal(dashboard.runs.length, 100);
    assert.equal(dashboard.runHistory.hasMore, true);
    const firstOlder: any = await (await request(`/api/runs?beforeRunId=${encodeURIComponent(dashboard.runs.at(-1).id)}`)).json();
    assert.equal(firstOlder.runs.length, 100);
    assert.equal(firstOlder.hasMore, true);
    assert.equal(firstOlder.runs[0].id, testRuns[104].id);
    assert.equal(firstOlder.runs.at(-1).id, testRuns[5].id);
    const secondOlder: any = await (await request(`/api/runs?beforeRunId=${encodeURIComponent(firstOlder.runs.at(-1).id)}`)).json();
    assert.equal(secondOlder.runs.length, 5);
    assert.equal(secondOlder.hasMore, false);
    assert.equal(secondOlder.runs[0].id, testRuns[4].id);
    assert.equal(secondOlder.runs.at(-1).id, testRuns[0].id);
    assert.equal(new Set([...dashboard.runs, ...firstOlder.runs, ...secondOlder.runs].map((run: any) => run.id)).size, 205);
    assert.equal((await request('/api/runs?limit=101')).status, 400);
    assert.equal((await request('/api/runs?beforeRunId=missing-history-cursor')).status, 404);
  } finally {
    await database.prepare("DELETE FROM runs WHERE id LIKE 'history-page-%'").run();
  }
});

test('credentials are encrypted at rest and never returned by dashboard', async () => {
  const response = await request('/api/sites/xingchi/credentials', 'PUT', { kind: 'bearer', value: 'secret-bearer-credential', refreshToken: 'secret-refresh-token' });
  assert.equal(response.status, 200);
  const database = await runtime.getD1Database('DB');
  const saved: any = await database.prepare('SELECT credential FROM sites WHERE id = ?').bind('xingchi').first();
  assert.ok(saved.credential.startsWith('v1.'));
  assert.ok(!saved.credential.includes('secret'));
  const body = await (await request('/api/dashboard')).text();
  assert.ok(!body.includes('secret-bearer-credential') && !body.includes('secret-refresh-token'));
  assert.equal((await request('/api/sites/openminds/credentials', 'PUT', { kind: 'bearer', value: 'bad' })).status, 400);
  assert.equal((await request('/api/sites/xingchi/credentials', 'PUT', { kind: 'cookie', value: 'session=bad' })).status, 400);
});

test('unconfigured arbitrary sites stay bookmarks until a check-in protocol is selected', async () => {
  assert.equal((await request('/api/sites', 'POST', { name: 'unsafe', url: 'https://xingchiapi.com.evil.example', mode: 'checkin' })).status, 400);
  assert.equal((await request('/api/sites', 'POST', { name: 'bad', url: 'javascript:alert(1)', mode: 'bookmark' })).status, 400);
  const created = await request('/api/sites', 'POST', { name: '示例', url: 'https://example.com', mode: 'bookmark' });
  assert.equal(created.status, 201);
  const { id }: any = await created.json();
  assert.equal((await request(`/api/sites/${id}`, 'DELETE')).status, 200);
});

test('changing site origin clears credentials', async () => {
  assert.equal((await request('/api/sites/xingchi', 'PUT', { url: 'https://apikey.casa' })).status, 200);
  const database = await runtime.getD1Database('DB');
  const saved: any = await database.prepare('SELECT credential FROM sites WHERE id = ?').bind('xingchi').first();
  assert.equal(saved.credential, null);
  await request('/api/sites/xingchi', 'PUT', { url: 'https://xingchiapi.com' });
});

test('missing credentials are logged without contacting websites and locks block duplicates', async () => {
  const database = await runtime.getD1Database('DB');
  await database.prepare('INSERT INTO execution_locks(site_id, token, expires_at) VALUES (?, ?, ?)').bind('casa', 'test-lock', Date.now() + 60000).run();
  const busy: any = await (await request('/api/checkin', 'POST', { siteIds: ['casa'] })).json();
  assert.equal(busy.results[0].status, 'running');
  assert.equal((await request('/api/sites/casa', 'DELETE')).status, 409);
  await database.prepare('DELETE FROM execution_locks WHERE site_id = ?').bind('casa').run();
  const response: any = await (await request('/api/checkin', 'POST', {})).json();
  assert.equal(response.results.length, 4);
  assert.ok(response.results.every((result: any) => result.status === 'needs_auth'));
  const dashboard: any = await (await request('/api/dashboard')).json();
  assert.equal(dashboard.runs.length, 4);
  assert.ok(dashboard.sites.filter((site: any) => site.mode !== 'bookmark').every((site: any) => site.todayStatus === 'needs_auth'));
});

test('settings persist and logged-out sessions lose browser access', async () => {
  assert.equal((await request('/api/settings', 'PUT', { dailyHour: 24 })).status, 400);
  assert.equal((await request('/api/settings', 'PUT', { autoEnabled: true, dailyHour: 10 })).status, 200);
  const dashboard: any = await (await request('/api/dashboard')).json();
  assert.equal(dashboard.settings.dailyHour, 10);
  assert.equal(dashboard.settings.autoEnabled, true);
  const logout = await request('/api/session', 'DELETE');
  assert.match(logout.headers.get('Set-Cookie')!, /Max-Age=0/);
  cookie = '';
  assert.equal((await request('/api/dashboard')).status, 401);
});

test('an in-flight token refresh cannot restore cleared or replace newer credentials', async () => {
  const login = await request('/api/session', 'POST', { password });
  cookie = login.headers.get('Set-Cookie')!.split(';')[0];
  const database = await runtime.getD1Database('DB');
  const env = {
    DB: database,
    ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  } as Env;

  async function verifyConcurrentChange(siteId: string, replacement?: string) {
    const priorCredential = { kind: 'bearer' as const, value: `old-${siteId}` };
    const encrypted = await encryptCredential(priorCredential, siteId, env.ENCRYPTION_KEY);
    await database.prepare('UPDATE sites SET credential = ?, credential_kind = ?, enabled = 1 WHERE id = ?')
      .bind(encrypted, 'bearer', siteId).run();
    const site = await database.prepare('SELECT * FROM sites WHERE id = ?').bind(siteId).first<SiteRow>();
    assert.ok(site);

    let continueAdapter!: () => void;
    let adapterStarted!: () => void;
    const waiting = new Promise<void>((resolve) => { continueAdapter = resolve; });
    const started = new Promise<void>((resolve) => { adapterStarted = resolve; });
    const run = runSite(env, site, 'manual', async () => {
      adapterStarted();
      await waiting;
      return { status: 'failed', message: '测试中的凭证刷新', credential: { ...priorCredential, value: `rotated-${siteId}` } };
    });
    await started;

    if (replacement) {
      const saved = await request(`/api/sites/${siteId}/credentials`, 'PUT', { kind: 'bearer', value: replacement });
      assert.equal(saved.status, 200);
    } else {
      const removed = await request(`/api/sites/${siteId}/credentials`, 'DELETE');
      assert.equal(removed.status, 200);
    }

    continueAdapter();
    await run;
    const current: any = await database.prepare('SELECT credential FROM sites WHERE id = ?').bind(siteId).first();
    if (!replacement) assert.equal(current.credential, null);
    else assert.equal((await decryptCredential(current.credential, siteId, env.ENCRYPTION_KEY)).value, replacement);
  }

  await verifyConcurrentChange('xingchi');
  await verifyConcurrentChange('casa', 'newer-user-token');
});

test('simultaneous runs share one execution and successful days skip repeat requests', async () => {
  const database = await runtime.getD1Database('DB');
  const env = { DB: database, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Env;
  const id = 'concurrency-test';
  const credential = await encryptCredential({ kind: 'bearer', value: 'test-token' }, id, env.ENCRYPTION_KEY);
  await database.prepare('INSERT INTO sites(id,name,url,mode,adapter,credential,created_at) VALUES (?,?,?,?,?,?,?)')
    .bind(id, '并发测试', 'https://xingchiapi.com', 'checkin', 'sub2api', credential, new Date().toISOString()).run();
  const site = await database.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
  assert.ok(site);
  let executions = 0;
  let release!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const first = runSite(env, site, 'manual', async () => {
    executions++;
    started();
    await paused;
    return { status: 'success', message: '已确认' };
  });
  await entered;
  const second = await runSite(env, site, 'manual', async () => {
    executions++;
    return { status: 'success', message: '不应执行' };
  });
  assert.equal(second.status, 'running');
  release();
  assert.equal((await first).status, 'success');
  assert.equal(executions, 1);
  assert.equal((await runSite(env, site, 'manual', async () => { throw new Error('same-day execution'); })).status, 'already');
});

test('scheduled runs respect Shanghai hour, opt-in, failed manual attempts and daily completion', async () => {
  const database = await runtime.getD1Database('DB');
  const env = { DB: database, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Env;
  const day = localDay();
  const id = 'schedule-test';
  const credential = await encryptCredential({ kind: 'bearer', value: 'test-token' }, id, env.ENCRYPTION_KEY);
  await database.prepare('INSERT INTO sites(id,name,url,mode,adapter,credential,auto_enabled,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, '定时测试', 'https://xingchiapi.com', 'checkin', 'sub2api', credential, 1, new Date().toISOString()).run();
  await database.prepare('INSERT INTO runs(id,site_id,site_name,trigger,status,message,started_at,day) VALUES (?,?,?,?,?,?,?,?)')
    .bind('failed-manual', id, '定时测试', 'manual', 'failed', '之前手动失败', new Date().toISOString(), day).run();
  await database.prepare("UPDATE user_settings SET auto_enabled = 1, daily_hour = 9 WHERE owner_id = 'owner'").run();
  const upstream = mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/v1/auth/me') return Response.json({ code: 0, data: { balance: 25 } });
    return Response.json({ code: 0, data: init?.method === 'POST' ? { status: { claimed_today: true }, amount: 1 } : { enabled: true, claimed_today: false } });
  });
  try {
    await runScheduled(env, Date.parse(`${day}T08:00:00+08:00`));
    assert.equal(upstream.mock.callCount(), 0);
    await runScheduled(env, Date.parse(`${day}T09:00:00+08:00`));
    assert.equal(upstream.mock.callCount(), 4);
    const run: any = await database.prepare("SELECT status, trigger, balance_before_value, balance_before_currency, balance_before_checked_at FROM runs WHERE site_id = ? AND trigger = 'scheduled'").bind(id).first();
    assert.deepEqual({ status: run.status, trigger: run.trigger, balanceBefore: run.balance_before_value, currency: run.balance_before_currency }, { status: 'success', trigger: 'scheduled', balanceBefore: 25, currency: 'USD' });
    assert.ok(run.balance_before_checked_at);
    await runScheduled(env, Date.parse(`${day}T10:00:00+08:00`));
    assert.equal(upstream.mock.callCount(), 4);
  } finally {
    upstream.mock.restore();
  }
});

test('configured public sites accept encrypted authentication and join manual check-ins', async () => {
  const created = await request('/api/sites', 'POST', {
    name: '新增签到站', url: 'https://console.example.com/dashboard', mode: 'checkin',
    checkinConfig: { protocol: 'newapi' },
  });
  assert.equal(created.status, 201);
  const { id }: any = await created.json();
  const database = await runtime.getD1Database('DB');
  try {
    const missing: any = await (await request('/api/checkin', 'POST', { siteIds: [id] })).json();
    assert.equal(missing.results[0].status, 'needs_auth');
    const saved = await request(`/api/sites/${id}/credentials`, 'PUT', { kind: 'cookie', value: 'session=private-new-cookie', userId: '42' });
    assert.equal(saved.status, 200);
    const dashboard: any = await (await request('/api/dashboard')).json();
    const added = dashboard.sites.find((site: any) => site.id === id);
    assert.equal(added.url, 'https://console.example.com');
    assert.equal(added.adapter, 'http');
    assert.deepEqual(added.checkinConfig, { protocol: 'newapi' });
    assert.equal(added.credentialConfigured, true);
    assert.ok(!JSON.stringify(dashboard).includes('private-new-cookie'));
    const row = await database.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
    assert.ok(row?.credential && !row.credential.includes('private-new-cookie'));

    const upstream = mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
      assert.equal(new Headers(init?.headers).get('cookie'), 'session=private-new-cookie');
      assert.equal(new Headers(init?.headers).get('new-api-user'), '42');
      return Response.json({ success: true, data: { quota: 5 } });
    });
    try {
      const result = await runCheckins({ DB: database, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Env, 'manual', [id]);
      assert.equal(result.results[0].status, 'success');
      assert.ok(upstream.mock.callCount() >= 2);
    } finally {
      upstream.mock.restore();
    }
  } finally {
    await request(`/api/sites/${id}`, 'DELETE');
  }
});

test('password credentials are accepted for Sub2API, Jarvis and New API sites and stay encrypted', async () => {
  const createdSites: string[] = [];
  const database = await runtime.getD1Database('DB');
  try {
    for (const [name, url, mode, protocol] of [
      ['Sub2API 账户密码', 'https://password-sub2api.example.com', 'account', 'sub2api'],
      ['贾维斯账户密码', 'https://password-jarvis.example.com', 'checkin', 'jarvis'],
      ['New API 账户密码', 'https://password-newapi.example.com', 'account', 'newapi'],
    ] as const) {
      const created: any = await (await request('/api/sites', 'POST', {
        name, url, mode, checkinConfig: { protocol },
      })).json();
      createdSites.push(created.id);
      const saved = await request(`/api/sites/${created.id}/credentials`, 'PUT', {
        kind: 'password', username: 'person@example.com', password: 'private-account-password',
      });
      assert.equal(saved.status, 200);
      const row = await database.prepare('SELECT * FROM sites WHERE id = ?').bind(created.id).first<SiteRow>();
      assert.ok(row?.credential && row.credential.startsWith('v1.'));
      assert.ok(!row.credential.includes('private-account-password') && !row.credential.includes('person@example.com'));
      assert.equal(row.credential_kind, 'password');
      assert.equal(row.credential_expires_at, null);
      assert.equal(row.has_refresh_token, 0);
    }
    const loginSite: any = await (await request('/api/sites', 'POST', {
      name: 'AgentRouter 登录奖励', url: 'https://agentrouter.org', mode: 'login',
    })).json();
    createdSites.push(loginSite.id);
    assert.equal((await request(`/api/sites/${loginSite.id}/credentials`, 'PUT', {
      kind: 'bearer', value: 'not-allowed-for-login-reward',
    })).status, 400);
    assert.equal((await request(`/api/sites/${loginSite.id}/credentials`, 'PUT', {
      kind: 'password', username: 'agentrouter-account', password: 'private-agentrouter-password',
    })).status, 200);

    const dashboardText = await (await request('/api/dashboard')).text();
    assert.ok(!dashboardText.includes('private-account-password') && !dashboardText.includes('person@example.com'));
    const dashboard: any = JSON.parse(dashboardText);
    for (const id of createdSites) {
      const siteRow = dashboard.sites.find((item: any) => item.id === id);
      assert.equal(siteRow.credentialKind, 'password');
      assert.equal(siteRow.credentialExpiresAt, null);
      assert.equal(siteRow.hasRefreshToken, false);
    }
  } finally {
    for (const id of createdSites) await request(`/api/sites/${id}`, 'DELETE');
  }
});

test('password-authorized Sub2API sites run check-ins and keep the account credential', async () => {
  const created: any = await (await request('/api/sites', 'POST', {
    name: 'OpenMinds 签到', url: 'https://openminds.one', mode: 'checkin', checkinConfig: { protocol: 'sub2api' },
  })).json();
  try {
    assert.equal((await request(`/api/sites/${created.id}/credentials`, 'PUT', {
      kind: 'password', username: 'person@example.com', password: 'private-account-password',
    })).status, 200);
    const database = await runtime.getD1Database('DB');
    const encryptionKey = Buffer.alloc(32, 7).toString('base64');
    const upstream = mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://openminds.one/api/v1/auth/login') {
        assert.equal(init?.method, 'POST');
        assert.deepEqual(JSON.parse(String(init?.body)), { email: 'person@example.com', password: 'private-account-password' });
        return Response.json({ code: 0, data: { access_token: 'temporary-access', refresh_token: 'temporary-refresh' } });
      }
      if (url === 'https://openminds.one/api/v1/user/checkin') {
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer temporary-access');
        return Response.json(init?.method === 'POST'
          ? { code: 0, data: { status: { claimed_today: true }, amount: 10 } }
          : { code: 0, data: { claimed_today: false } });
      }
      if (url === 'https://openminds.one/api/v1/auth/me') {
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer temporary-access');
        return Response.json({ code: 0, data: { balance: 12.5 } });
      }
      throw new Error(`Unexpected request ${url}`);
    });
    try {
      const result = await runCheckins({ DB: database, ENCRYPTION_KEY: encryptionKey } as Env, 'manual', [created.id]);
      assert.equal(result.results[0].status, 'success');
      assert.deepEqual(upstream.mock.calls.map(call => new URL(String(call.arguments[0])).pathname), [
        '/api/v1/auth/login', '/api/v1/auth/me', '/api/v1/user/checkin', '/api/v1/user/checkin', '/api/v1/auth/me',
      ]);
      assert.equal(result.results[0].balanceBefore?.value, 12.5);
      assert.doesNotMatch(JSON.stringify(result), /private-account-password|temporary-access|temporary-refresh|person@example/);
    } finally {
      upstream.mock.restore();
    }
    const row = await database.prepare('SELECT credential_kind, has_refresh_token, credential FROM sites WHERE id = ?').bind(created.id).first<SiteRow>();
    assert.equal(row?.credential_kind, 'password');
    assert.equal(row?.has_refresh_token, 0);
    assert.deepEqual(await decryptCredential(row!.credential!, created.id, encryptionKey), {
      kind: 'password', value: '', username: 'person@example.com', password: 'private-account-password',
    });
  } finally {
    await request(`/api/sites/${created.id}`, 'DELETE');
  }
});

test('an existing bookmark can become a configured check-in site and ordinary edits retain authorization', async () => {
  const created: any = await (await request('/api/sites', 'POST', { name: '已有收藏', url: 'https://saved.example.com', mode: 'bookmark' })).json();
  const id = created.id;
  const database = await runtime.getD1Database('DB');
  try {
    assert.equal((await request(`/api/sites/${id}`, 'PUT', { mode: 'checkin', checkinConfig: { protocol: 'sub2api' }, autoEnabled: true })).status, 200);
    assert.equal((await request(`/api/sites/${id}/credentials`, 'PUT', { kind: 'bearer', value: 'upgrade-token', refreshToken: 'upgrade-refresh' })).status, 200);
    const before = await database.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
    assert.ok(before);
    assert.equal((await request(`/api/sites/${id}`, 'PUT', { name: '已改名称', enabled: false })).status, 200);
    const edited = await database.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
    assert.equal(edited?.credential, before.credential);
    assert.equal(edited?.checkin_config, before.checkin_config);
    assert.equal(edited?.auto_enabled, 1);
    assert.equal((await request(`/api/sites/${id}`, 'PUT', { checkinConfig: { protocol: 'omniai' } })).status, 200);
    const changed = await database.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
    assert.equal(changed?.credential, null);
    assert.equal(changed?.has_refresh_token, 0);
    assert.equal((await request(`/api/sites/${id}`, 'PUT', { mode: 'bookmark' })).status, 200);
    const bookmark = await database.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
    assert.equal(bookmark?.checkin_config, null);
    assert.equal(bookmark?.adapter, 'none');
    assert.equal(bookmark?.auto_enabled, 0);
  } finally {
    await request(`/api/sites/${id}`, 'DELETE');
  }
});

test('invalid configured requests and incompatible credentials return validation errors', async () => {
  for (const url of ['https://localhost', 'https://127.0.0.1', 'https://service.internal', 'https://example.com:8443']) {
    assert.equal((await request('/api/sites', 'POST', { name: '无效地址', url, mode: 'checkin', checkinConfig: { protocol: 'newapi' } })).status, 400);
  }
  for (const checkinConfig of [
    { protocol: 'unknown' },
    { protocol: 'custom' },
    { protocol: 'custom', path: '//elsewhere.example.com/claim', method: 'POST', successPath: 'success', successValue: true },
    { protocol: 'custom', path: '/checkin', method: 'GET', body: '{}', successPath: 'success', successValue: true },
    { protocol: 'agentrouter' },
  ]) {
    assert.equal((await request('/api/sites', 'POST', { name: '无效配置', url: 'https://config.example.com', mode: 'checkin', checkinConfig })).status, 400);
  }
  const created: any = await (await request('/api/sites', 'POST', {
    name: '校验凭据', url: 'https://auth.example.com', mode: 'checkin',
    checkinConfig: { protocol: 'custom', path: '/api/checkin', method: 'POST', successPath: 'success', successValue: true },
  })).json();
  try {
    for (const credential of [
      { kind: 'password', username: 'user', password: 'secret' },
      { kind: 'bearer', value: 'Bearer ' },
      { kind: 'bearer', value: 'value', userId: 'not-a-number' },
      { kind: 'cookie', value: 'session=value\nheader=injected' },
      { kind: 'bearer', value: 'value', refreshToken: 'unsupported' },
    ]) {
      assert.equal((await request(`/api/sites/${created.id}/credentials`, 'PUT', credential)).status, 400);
    }
  } finally {
    await request(`/api/sites/${created.id}`, 'DELETE');
  }
});

test('a protocol edit during token refresh prevents stale credential writeback', async () => {
  const database = await runtime.getD1Database('DB');
  const created: any = await (await request('/api/sites', 'POST', {
    name: '配置并发', url: 'https://concurrent.example.com', mode: 'checkin', checkinConfig: { protocol: 'sub2api' },
  })).json();
  const id = created.id;
  const env = { DB: database, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Env;
  await request(`/api/sites/${id}/credentials`, 'PUT', { kind: 'bearer', value: 'unchanged-token' });
  const site = await database.prepare('SELECT * FROM sites WHERE id = ?').bind(id).first<SiteRow>();
  assert.ok(site);
  let release!: () => void;
  let started!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const execution = runSite(env, site, 'manual', async () => {
    started();
    await paused;
    return { status: 'failed', message: '刷新后签到失败', credential: { kind: 'bearer', value: 'stale-rotated-token' } };
  });
  await entered;
  try {
    await database.prepare('UPDATE sites SET checkin_config = ? WHERE id = ?').bind(JSON.stringify({ protocol: 'omniai' }), id).run();
    release();
    await execution;
    const row = await database.prepare('SELECT credential FROM sites WHERE id = ?').bind(id).first<{ credential: string }>();
    assert.ok(row);
    assert.equal((await decryptCredential(row.credential, id, env.ENCRYPTION_KEY)).value, 'unchanged-token');
  } finally {
    release();
    await execution;
    await request(`/api/sites/${id}`, 'DELETE');
  }
});

test('a delayed credential clear cannot erase newer authorization or authorization for an edited target', async () => {
  const database = await runtime.getD1Database('DB');
  const created: any = await (await request('/api/sites', 'POST', {
    name: '清除凭据并发', url: 'https://clear.example.com', mode: 'checkin', checkinConfig: { protocol: 'newapi' }, autoEnabled: true,
  })).json();
  const id = created.id;
  try {
    for (const changeTarget of [false, true]) {
      assert.equal((await request(`/api/sites/${id}/credentials`, 'PUT', { kind: 'bearer', value: 'prior-token' })).status, 200);
      let release!: () => void;
      let started!: () => void;
      const paused = new Promise<void>((resolve) => { release = resolve; });
      const entered = new Promise<void>((resolve) => { started = resolve; });
      const delayedDatabase = {
        prepare(sql: string) {
          const statement = database.prepare(sql);
          if (!sql.startsWith('UPDATE sites SET credential = NULL')) return statement;
          return {
            bind(...values: unknown[]) {
              const bound = statement.bind(...values);
              return {
                async run() {
                  started();
                  await paused;
                  return bound.run();
                },
              };
            },
          };
        },
      } as unknown as D1Database;
      const deletion = worker.fetch(new Request(`${origin}/api/sites/${id}/credentials`, {
        method: 'DELETE', headers: { Cookie: cookie, Origin: origin },
      }), {
        DB: delayedDatabase,
        ADMIN_PASSWORD: password,
        SESSION_SECRET: 's'.repeat(40),
        ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      } as Env, {} as ExecutionContext);
      await entered;
      try {
        if (changeTarget) {
          assert.equal((await request(`/api/sites/${id}`, 'PUT', { url: 'https://changed.example.com' })).status, 200);
        }
        assert.equal((await request(`/api/sites/${id}/credentials`, 'PUT', { kind: 'bearer', value: 'newer-token' })).status, 200);
        release();
        const response = await deletion;
        assert.equal(response.status, 409);
        assert.match((await response.json() as { error: string }).error, /凭据刚刚发生变化/);
        const saved = await database.prepare('SELECT credential, auto_enabled FROM sites WHERE id = ?').bind(id).first<{ credential: string; auto_enabled: number }>();
        assert.ok(saved);
        assert.equal((await decryptCredential(saved.credential, id, Buffer.alloc(32, 7).toString('base64'))).value, 'newer-token');
        assert.equal(saved.auto_enabled, 1);
      } finally {
        release();
        await deletion;
      }
    }
    assert.equal((await request(`/api/sites/${id}/credentials`, 'DELETE')).status, 200);
    const cleared = await database.prepare('SELECT credential, auto_enabled FROM sites WHERE id = ?').bind(id).first<{ credential: string | null; auto_enabled: number }>();
    assert.deepEqual({ ...cleared }, { credential: null, auto_enabled: 0 });
  } finally {
    await request(`/api/sites/${id}`, 'DELETE');
  }
});

test('the custom check-in migration preserves legacy site records, credentials, history and settings', async () => {
  const database = await runtime.getD1Database('LEGACY_DB');
  const initial = await readFile('migrations/0001_initial.sql', 'utf8');
  await database.batch(initial.split(';').map((sql) => sql.trim()).filter(Boolean).map((sql) => database.prepare(sql)));
  const encrypted = await encryptCredential({ kind: 'bearer', value: 'legacy-private-token' }, 'xingchi', Buffer.alloc(32, 7).toString('base64'));
  await database.prepare('UPDATE sites SET credential = ?, credential_kind = ?, has_refresh_token = 1, user_id = ?, enabled = 0, auto_enabled = 1 WHERE id = ?')
    .bind(encrypted, 'bearer', '42', 'xingchi').run();
  await database.prepare('INSERT INTO sites(id,name,url,mode,adapter,created_at) VALUES (?,?,?,?,?,?)')
    .bind('legacy-bookmark', '用户收藏', 'https://saved.example.com/path', 'bookmark', 'none', '2026-01-01T00:00:00Z').run();
  await database.prepare('INSERT INTO runs(id,site_id,site_name,trigger,status,message,started_at,day) VALUES (?,?,?,?,?,?,?,?)')
    .bind('legacy-run', 'xingchi', '星驰 API', 'manual', 'success', '历史记录', '2026-12-13T01:00:00Z', '2026-12-13').run();
  await database.prepare('UPDATE settings SET auto_enabled = 1, daily_hour = 17 WHERE id = 1').run();
  const before = await database.prepare('SELECT * FROM sites ORDER BY rowid').all();
  const migration = await readFile('migrations/0002_custom_checkins.sql', 'utf8');
  await database.batch(migration.split(';').map((sql) => sql.trim()).filter(Boolean).map((sql) => database.prepare(sql)));
  const after = await database.prepare('SELECT * FROM sites ORDER BY rowid').all();
  assert.deepEqual(after.results.map((row: any) => {
    const { checkin_config, ...original } = row;
    assert.equal(checkin_config, null);
    return original;
  }), before.results);
  const run: any = await database.prepare('SELECT status FROM runs WHERE id = ?').bind('legacy-run').first();
  assert.equal(run.status, 'success');
  const settings: any = await database.prepare('SELECT auto_enabled, daily_hour FROM settings WHERE id = 1').first();
  assert.deepEqual({ ...settings }, { auto_enabled: 1, daily_hour: 17 });
});
