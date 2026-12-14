import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, mock, test } from 'node:test';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { decryptCredential, encryptCredential } from '../src/worker/security.ts';
import { runScheduled, runSite } from '../src/worker/runner.ts';
import { localDay } from '../src/worker/sites.ts';
import type { Env, SiteRow } from '../src/worker/types.ts';

let runtime: Miniflare;
let cookie = '';
const password = 'integration-admin-password';
const origin = 'http://localhost';

before(async () => {
  const bundle = await build({ entryPoints: ['src/worker/index.ts'], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: '2026-06-01',
    d1Databases: ['DB'],
    bindings: { ADMIN_PASSWORD: password, SESSION_SECRET: 's'.repeat(40), ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') },
  }));
  const database = await runtime.getD1Database('DB');
  const migration = await readFile('migrations/0001_initial.sql', 'utf8');
  await database.batch(migration.split(';').map((sql) => sql.trim()).filter(Boolean).map((sql) => database.prepare(sql)));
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
  assert.equal((await request('/api/session', 'POST', { password }, '', 'https://evil.example')).status, 403);
  assert.equal((await request('/api/session', 'POST', { password: 'wrong' })).status, 401);
  const login = await request('/api/session', 'POST', { password });
  assert.equal(login.status, 200);
  const sessionHeader = login.headers.get('Set-Cookie')!;
  assert.match(sessionHeader, /HttpOnly/);
  assert.match(sessionHeader, /SameSite=Strict/);
  cookie = sessionHeader.split(';')[0];
  assert.deepEqual(await (await request('/api/session')).json(), { configured: true, authenticated: true });
});

test('initial dashboard contains six sites and no credential material', async () => {
  const response = await request('/api/dashboard');
  assert.equal(response.status, 200);
  const dashboard: any = await response.json();
  assert.equal(dashboard.sites.length, 6);
  assert.equal(dashboard.sites.filter((site: any) => site.mode === 'bookmark').length, 2);
  assert.equal(dashboard.settings.autoEnabled, false);
  assert.equal(dashboard.settings.timeZone, 'Asia/Shanghai');
  assert.ok(dashboard.sites.every((site: any) => site.status === 'idle' && !site.credentialConfigured && !('credential' in site)));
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

test('arbitrary sites are bookmarks and cannot receive saved authentication', async () => {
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
  await database.prepare('UPDATE settings SET auto_enabled = 1, daily_hour = 9 WHERE id = 1').run();
  const upstream = mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    return Response.json({ code: 0, data: init?.method === 'POST' ? { status: { claimed_today: true }, amount: 1 } : { enabled: true, claimed_today: false } });
  });
  try {
    await runScheduled(env, Date.parse(`${day}T08:00:00+08:00`));
    assert.equal(upstream.mock.callCount(), 0);
    await runScheduled(env, Date.parse(`${day}T09:00:00+08:00`));
    assert.equal(upstream.mock.callCount(), 2);
    const run: any = await database.prepare("SELECT status, trigger FROM runs WHERE site_id = ? AND trigger = 'scheduled'").bind(id).first();
    assert.deepEqual({ ...run }, { status: 'success', trigger: 'scheduled' });
    await runScheduled(env, Date.parse(`${day}T10:00:00+08:00`));
    assert.equal(upstream.mock.callCount(), 2);
  } finally {
    upstream.mock.restore();
  }
});
