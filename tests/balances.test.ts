import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, mock, test } from 'node:test';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { runBalance } from '../src/worker/balances.ts';
import { runCheckins, runScheduled, runSite } from '../src/worker/runner.ts';
import { decryptCredential, encryptCredential } from '../src/worker/security.ts';
import { getDashboard, getSite } from '../src/worker/store.ts';
import { localDay } from '../src/worker/sites.ts';
import type { BalanceResult, Env, SiteRow } from '../src/worker/types.ts';

let runtime: Miniflare;
let env: Env;
let cookie = '';
const password = 'balance-admin-password';
const origin = 'https://balance.test';
const key = Buffer.alloc(32, 7).toString('base64');

before(async () => {
  const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
  const bundle = await build({ entryPoints: ['src/worker/index.ts'], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags ?? [],
    d1Databases: ['DB', 'LEGACY_DB'],
    bindings: { ADMIN_PASSWORD: password, SESSION_SECRET: 's'.repeat(40), ENCRYPTION_KEY: key },
  }));
  const database = await runtime.getD1Database('DB');
  for (const name of (await readdir('migrations')).filter((name) => name.endsWith('.sql')).sort()) {
    await applyMigration(database, name);
  }
  env = { DB: database, ENCRYPTION_KEY: key } as Env;
  const login = await request('/api/session', 'POST', { username: 'admin', password });
  assert.equal(login.status, 200);
  cookie = login.headers.get('set-cookie')!.split(';')[0];
});

after(async () => { await runtime?.dispose(); });

async function applyMigration(database: D1Database, filename: string) {
  const sql = await readFile(`migrations/${filename}`, 'utf8');
  await database.batch(sql.split(';').map((part) => part.trim()).filter(Boolean).map((part) => database.prepare(part)));
}

function request(path: string, method = 'GET', body?: unknown, session = cookie) {
  return runtime.dispatchFetch(origin + path, {
    method, headers: { Origin: origin, Cookie: session, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function accountSite(id: string, ownerId = 'owner') {
  const credential = await encryptCredential({ kind: 'bearer', value: 'balance-test-token' }, id, key);
  await env.DB.prepare('INSERT INTO sites(id, owner_id, name, url, mode, adapter, checkin_config, credential, credential_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, ownerId, '余额账户', 'https://account.example.com', 'account', 'http', JSON.stringify({ protocol: 'sub2api' }), credential, 'bearer', new Date().toISOString()).run();
  return (await getSite(env, id, ownerId))!;
}

test('built-in check-in accounts preserve authorization and protocol when switching to balance-only mode and back', async () => {
  for (const [id, protocol] of [['xingchi', 'sub2api'], ['omniai', 'omniai'], ['casa', 'casa']] as const) {
    assert.equal((await getSite(env, id))?.checkin_config, null);
    const saved = await request(`/api/sites/${id}/credentials`, 'PUT', { kind: 'bearer', value: 'mode-transition-token', refreshToken: 'mode-transition-refresh', userId: '42' });
    assert.equal(saved.status, 200);
    const initial = (await getSite(env, id))!;
    await runBalance(env, id, 'owner', async () => ({ status: 'success', message: '余额已更新', value: 7.5, currency: 'USD' }));
    for (const mode of ['account', 'checkin'] as const) {
      assert.equal((await request(`/api/sites/${id}`, 'PUT', { mode })).status, 200);
      const current = (await getSite(env, id))!;
      assert.equal(current.mode, mode);
      assert.deepEqual(JSON.parse(current.checkin_config!), { protocol });
      assert.equal(current.credential, initial.credential);
      assert.equal(current.credential_kind, initial.credential_kind);
      assert.equal(current.credential_expires_at, initial.credential_expires_at);
      assert.equal(current.has_refresh_token, initial.has_refresh_token);
      assert.equal(current.user_id, initial.user_id);
      assert.equal((await getDashboard(env)).sites.find((site) => site.id === id)?.balance?.value, 7.5);
    }
  }
});

test('new balance-only accounts infer known site protocols and use Sub2API as the unknown-site default', async () => {
  for (const [url, protocol] of [
    ['https://xingchiapi.com', 'sub2api'],
    ['https://sub.omniai.cc', 'omniai'],
    ['https://apikey.casa', 'casa'],
    ['https://jarvisai.to', 'jarvis'],
    ['https://agentrouter.org', 'newapi'],
    ['https://new-account.example.com', 'sub2api'],
  ] as const) {
    const created = await request('/api/sites', 'POST', { name: '默认余额协议', url, mode: 'account' });
    assert.equal(created.status, 201);
    const { id }: any = await created.json();
    const site = (await getSite(env, id))!;
    assert.deepEqual(JSON.parse(site.checkin_config!), { protocol });
    assert.equal(site.adapter, 'http');
    assert.equal(site.auto_enabled, 0);
  }
});

test('account mode stores authorization but never participates in manual or scheduled check-ins', async () => {
  const created = await request('/api/sites', 'POST', { name: '只查余额', url: 'https://account.example.com', mode: 'account', checkinConfig: { protocol: 'sub2api' } });
  assert.equal(created.status, 201);
  const { id }: any = await created.json();
  assert.equal((await request(`/api/sites/${id}/credentials`, 'PUT', { kind: 'bearer', value: 'account-only-token' })).status, 200);
  await env.DB.prepare('UPDATE sites SET auto_enabled = 1 WHERE id = ?').bind(id).run();
  await env.DB.prepare("UPDATE user_settings SET auto_enabled = 1, daily_hour = 0 WHERE owner_id = 'owner'").run();
  assert.deepEqual(await runCheckins(env, 'manual', [id]), { results: [] });
  assert.equal((await runSite(env, (await getSite(env, id))!, 'manual', async () => { throw new Error('Account mode must not execute'); })).status, 'failed');
  await runScheduled(env, Date.parse(`${localDay()}T12:00:00+08:00`));
  const count = await env.DB.prepare('SELECT COUNT(*) AS count FROM runs WHERE site_id = ?').bind(id).first<{ count: number }>();
  assert.equal(count?.count, 0);
});

test('balance snapshots distinguish confirmed zero from missing data and retain owner isolation', async () => {
  const ownerSite = await accountSite('zero-balance');
  const value = await runBalance(env, ownerSite.id, 'owner', async () => ({ status: 'success', message: '余额已更新', value: 0, currency: 'USD' }));
  assert.equal(value.value, 0);
  assert.equal(value.status, 'success');
  assert.ok(value.checkedAt);
  const dashboard = await getDashboard(env);
  assert.equal(dashboard.sites.find((site) => site.id === ownerSite.id)?.balance?.value, 0);
  assert.equal(dashboard.sites.find((site) => site.id === ownerSite.id)?.balanceSupported, true);

  const malformed = await runBalance(env, ownerSite.id, 'owner', async () => ({ status: 'success', message: 'missing balance' }));
  assert.equal(malformed.status, 'failed');
  assert.equal(malformed.value, null);
  const failed = await runBalance(env, ownerSite.id, 'owner', async () => ({ status: 'needs_auth', message: '令牌已过期' }));
  assert.equal(failed.value, null);
  assert.equal(failed.status, 'needs_auth');

  const created = await request('/api/users', 'POST', { username: 'balance_member', password: 'independent-member-password' });
  const { id }: any = await created.json();
  const login = await request('/api/session', 'POST', { username: 'balance_member', password: 'independent-member-password' }, '');
  const memberCookie = login.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await request('/api/balances', 'POST', { siteIds: [ownerSite.id] }, memberCookie)).status, 404);
  assert.ok(!(await getDashboard(env, id)).sites.some((site) => site.id === ownerSite.id));
  assert.equal((await runBalance(env, ownerSite.id, id, async () => { throw new Error('Cross-owner request'); })).status, 'needs_action');
});

test('a failed balance refresh retains its last successful snapshot and current error', async () => {
  const site = await accountSite('retained-balance');
  const success = await runBalance(env, site.id, 'owner', async () => ({
    status: 'success', message: '余额已更新', value: 88.25, currency: 'USD',
  }));
  assert.equal(success.lastSuccess?.value, 88.25);
  const failure = await runBalance(env, site.id, 'owner', async () => ({
    status: 'needs_auth', message: '登录凭据已失效',
  }));
  assert.equal(failure.status, 'needs_auth');
  assert.equal(failure.value, null);
  assert.equal(failure.lastSuccess?.value, 88.25);
  assert.equal(failure.lastSuccess?.checkedAt, success.checkedAt);
  const dashboard = await getDashboard(env);
  const balance = dashboard.sites.find((item) => item.id === site.id)?.balance;
  assert.equal(balance?.status, 'needs_auth');
  assert.equal(balance?.value, 88.25);
  assert.deepEqual(balance?.lastSuccess, { value: 88.25, currency: 'USD', checkedAt: success.checkedAt });
});

test('check-in snapshots the preceding balance and keeps it on the site card data', async () => {
  const site = await accountSite('precheckin-balance');
  await env.DB.prepare('UPDATE sites SET mode = ?, adapter = ?, url = ?, checkin_config = NULL WHERE id = ?').bind('checkin', 'sub2api', 'https://xingchiapi.com', site.id).run();
  const checkedAt = '2026-12-17T01:00:00.000Z';
  await env.DB.prepare('INSERT INTO site_balances(site_id, owner_id, value, currency, status, message, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(site.id, 'owner', 35, 'USD', 'success', '已更新', checkedAt).run();

  let balanceQueries = 0;
  const upstream = mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? 'GET';
    if (path === '/api/v1/auth/me') {
      balanceQueries++;
      return Response.json({ code: 0, data: { balance: balanceQueries === 1 ? 42 : 43 } });
    }
    if (path === '/api/v1/user/checkin' && method === 'GET') {
      return Response.json({ code: 0, data: { claimed_today: false, enabled: true, amount: 1 } });
    }
    if (path === '/api/v1/user/checkin' && method === 'POST') {
      return Response.json({ code: 0, data: { status: { claimed_today: true }, amount: 1 } });
    }
    return Response.json({ code: 1 }, { status: 404 });
  });
  try {
    const result = await runSite(env, (await getSite(env, site.id))!, 'manual');
    assert.equal(result.status, 'success');

    const dashboard = await getDashboard(env);
    assert.equal(dashboard.sites.find((item) => item.id === site.id)?.balance?.value, 43);
    assert.deepEqual(dashboard.sites.find((item) => item.id === site.id)?.lastCheckinBalance, {
      siteId: site.id,
      value: 42,
      currency: 'USD',
      status: 'success',
      message: '签到前余额',
      checkedAt: dashboard.runs.find((item) => item.siteId === site.id)?.balanceBefore?.checkedAt,
    });
    assert.equal(dashboard.runs.find((item) => item.siteId === site.id)?.balanceBefore?.value, 42);
    assert.deepEqual(result.balanceBefore, dashboard.runs.find((item) => item.siteId === site.id)?.balanceBefore);
    assert.deepEqual(result.balanceBefore, dashboard.sites.find((item) => item.id === site.id)?.lastCheckinBalance);
    const duplicate = await runSite(env, (await getSite(env, site.id))!, 'manual');
    assert.equal(duplicate.status, 'already');
    assert.deepEqual(duplicate.balanceBefore, result.balanceBefore);
    assert.equal(balanceQueries, 2);
    assert.equal(upstream.mock.callCount(), 4);
  } finally {
    upstream.mock.restore();
  }
});

test('an interrupted pre-check-in balance write never snapshots an earlier cached amount', async () => {
  const site = await accountSite('balance-write-failure');
  await env.DB.prepare("UPDATE sites SET mode = 'checkin' WHERE id = ?").bind(site.id).run();
  await runBalance(env, site.id, 'owner', async () => ({ status: 'success', message: 'old', value: 99, currency: 'USD' }));
  let failWrite = true;
  const database = new Proxy(env.DB, {
    get(target, key) {
      if (key !== 'prepare') return Reflect.get(target, key, target);
      return (sql: string) => {
        if (failWrite && sql.startsWith('INSERT INTO site_balances')) {
          failWrite = false;
          throw new Error('simulated balance write failure');
        }
        return target.prepare(sql);
      };
    },
  });
  const upstream = mock.method(globalThis, 'fetch', async (input: unknown) => {
    if (String(input).endsWith('/auth/me')) return Response.json({ code: 0, data: { balance: 5 } });
    return Response.json({ code: 0, data: { claimed_today: true } });
  });
  try {
    const result = await runSite({ ...env, DB: database }, site, 'manual');
    assert.equal(result.status, 'already');
    assert.equal(result.balanceBefore?.status, 'failed');
    assert.equal(result.balanceBefore.value, null);
    const dashboard = await getDashboard(env);
    assert.deepEqual(dashboard.runs.find(run => run.siteId === site.id)?.balanceBefore, result.balanceBefore);
    assert.equal(dashboard.sites.find(item => item.id === site.id)?.balance?.value, 5);
  } finally {
    upstream.mock.restore();
  }
});

test('replacing credentials during the balance check cannot sign in a different account', async () => {
  const site = await accountSite('balance-before-replacement');
  await env.DB.prepare("UPDATE sites SET mode = 'checkin' WHERE id = ?").bind(site.id).run();
  const upstream = mock.method(globalThis, 'fetch', async () => {
    const response = await request(`/api/sites/${site.id}/credentials`, 'PUT', { kind: 'bearer', value: 'new-account-token' });
    assert.equal(response.status, 200);
    return Response.json({ code: 0, data: { balance: 12 } });
  });
  try {
    const result = await runSite(env, site, 'manual');
    assert.equal(result.status, 'needs_action');
    assert.equal(upstream.mock.callCount(), 1);
    assert.equal((await getDashboard(env)).runs.some(run => run.siteId === site.id), false);
    assert.equal(await env.DB.prepare('SELECT token FROM execution_locks WHERE site_id = ?').bind(site.id).first(), null);
  } finally {
    upstream.mock.restore();
  }
});

test('a rotated bearer from the balance query is used for check-in and the final balance', async () => {
  const site = await accountSite('balance-before-rotation');
  await env.DB.prepare("UPDATE sites SET mode = 'checkin' WHERE id = ?").bind(site.id).run();
  await request(`/api/sites/${site.id}/credentials`, 'PUT', { kind: 'bearer', value: 'old-token', refreshToken: 'refresh-me' });
  const headers: (string | null)[] = [];
  const upstream = mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('authorization');
    headers.push(auth);
    if (String(input).endsWith('/auth/refresh')) return Response.json({ code: 0, data: { access_token: 'renewed-token' } });
    if (auth === 'Bearer old-token') return Response.json({}, { status: 401 });
    if (String(input).endsWith('/auth/me')) return Response.json({ code: 0, data: { balance: 0 } });
    return Response.json({ code: 0, data: { claimed_today: true } });
  });
  try {
    const result = await runSite(env, site, 'manual');
    assert.equal(result.status, 'already');
    assert.equal(result.balanceBefore?.value, 0);
    assert.deepEqual(headers, ['Bearer old-token', null, 'Bearer renewed-token', 'Bearer renewed-token', 'Bearer renewed-token']);
  } finally {
    upstream.mock.restore();
  }
});

test('clearing credentials or changing the target while a balance request runs prevents stale results and token restoration', async () => {
  for (const operation of ['clear', 'target'] as const) {
    const site = await accountSite(`concurrent-balance-${operation}`);
    let continueRequest!: () => void;
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => { continueRequest = resolve; });
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const execution = runBalance(env, site.id, 'owner', async (_site, credential) => {
      entered();
      await waiting;
      return { status: 'success', message: 'old result', value: 123, currency: 'USD', credential: { ...credential, value: 'rotated-old-token' } };
    });
    await started;
    const response = operation === 'clear'
      ? await request(`/api/sites/${site.id}/credentials`, 'DELETE')
      : await request(`/api/sites/${site.id}`, 'PUT', { url: 'https://different.example.com' });
    assert.equal(response.status, 200);
    continueRequest();
    const result = await execution;
    assert.equal(result.status, 'needs_action');
    assert.equal(result.value, null);
    const current = await getSite(env, site.id);
    assert.equal(current?.credential, null);
    const balance = await env.DB.prepare('SELECT * FROM site_balances WHERE site_id = ?').bind(site.id).first();
    assert.equal(balance, null);
  }
});

test('a superseded execution cannot overwrite a balance or rotated credential or remove the next lock', async () => {
  for (const rotate of [false, true]) {
    const site = await accountSite('lost-execution-lock-' + rotate);
    const result = await runBalance(env, site.id, 'owner', async (_target, credential) => {
      await env.DB.prepare("UPDATE execution_locks SET token = 'next-run' WHERE site_id = ?").bind(site.id).run();
      return { status: 'success', message: 'late', value: 21, currency: 'USD', credential: rotate ? { ...credential, value: 'late-token' } : credential };
    });
    assert.equal(result.status, 'needs_action');
    assert.equal(result.value, null);
    assert.equal((await getSite(env, site.id))?.credential, site.credential);
    assert.equal(await env.DB.prepare('SELECT value FROM site_balances WHERE site_id = ?').bind(site.id).first(), null);
    assert.equal(await env.DB.prepare('SELECT token FROM execution_locks WHERE site_id = ?').bind(site.id).first('token'), 'next-run');
  }
});

test('successful token rotation persists expiry while ordinary account mode changes retain authorization', async () => {
  const site = await accountSite('rotated-balance');
  const expiry = Math.floor(Date.now() / 1000) + 3600;
  const jwt = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ exp: expiry })).toString('base64url')}.fake-signature`;
  assert.equal((await runBalance(env, site.id, 'owner', async (_target, credential) => ({
    status: 'success', message: '已更新', value: 12.5, currency: 'USD', credential: { ...credential, value: jwt, refreshToken: 'new-refresh' },
  }))).value, 12.5);
  let row = (await getSite(env, site.id))!;
  assert.equal(row.credential_expires_at, new Date(expiry * 1000).toISOString());
  assert.equal((await decryptCredential(row.credential!, site.id, key)).value, jwt);
  const ciphertext = row.credential;
  assert.equal((await request(`/api/sites/${site.id}`, 'PUT', { mode: 'checkin' })).status, 200);
  row = (await getSite(env, site.id))!;
  assert.equal(row.credential, ciphertext);
  assert.equal((await request(`/api/sites/${site.id}`, 'PUT', { name: '重命名' })).status, 200);
  assert.equal((await getDashboard(env)).sites.find((value) => value.id === site.id)?.balance?.value, 12.5);
  assert.equal((await request(`/api/sites/${site.id}/credentials`, 'PUT', { kind: 'bearer', value: 'replacement-token' })).status, 200);
  assert.equal((await getDashboard(env)).sites.find((value) => value.id === site.id)?.balance, null);
});

test('balance migration preserves every existing site field, ownership and encrypted credential', async () => {
  const database = await runtime.getD1Database('LEGACY_DB');
  for (const name of ['0001_initial.sql', '0002_custom_checkins.sql', '0003_multiuser.sql', '0004_default_sites.sql']) await applyMigration(database, name);
  const credential = await encryptCredential({ kind: 'bearer', value: 'legacy-private-token' }, 'xingchi', key);
  await database.prepare('UPDATE sites SET credential = ?, credential_kind = ?, has_refresh_token = 1 WHERE id = ?').bind(credential, 'bearer', 'xingchi').run();
  const prior = (await database.prepare('SELECT * FROM sites ORDER BY rowid').all()).results;
  await applyMigration(database, '0005_account_balances.sql');
  const after = (await database.prepare('SELECT * FROM sites ORDER BY rowid').all()).results;
  assert.deepEqual(after.map((row) => {
    const { credential_expires_at, ...original } = row;
    assert.equal(credential_expires_at, null);
    return original;
  }), prior);
  await applyMigration(database, '0006_checkin_balance_snapshot.sql');
  const runColumns = await database.prepare('PRAGMA table_info(runs)').all<{ name: string }>();
  assert.ok(runColumns.results.some((column) => column.name === 'balance_before_value'));
  assert.ok(runColumns.results.some((column) => column.name === 'balance_before_currency'));
  assert.ok(runColumns.results.some((column) => column.name === 'balance_before_checked_at'));
});
