import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, mock, test } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { encryptCredential } from '../src/worker/security.ts';
import { runScheduled } from '../src/worker/runner.ts';
import { localDay } from '../src/worker/sites.ts';
import { loginChallenges } from '../src/shared/checkin.ts';
import type { Env, SiteRow } from '../src/worker/types.ts';

let runtime: Miniflare;
let env: Env;
const encryptionKey = Buffer.alloc(32, 7).toString('base64');

before(async () => {
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } };',
    compatibilityDate: '2026-06-01',
    d1Databases: ['DB'],
  }));
  const database = await runtime.getD1Database('DB');
  for (const filename of (await readdir('migrations')).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = await readFile(`migrations/${filename}`, 'utf8');
    await database.batch(sql.split(';').map((statement) => statement.trim()).filter(Boolean).map((statement) => database.prepare(statement)));
  }
  env = { DB: database, ENCRYPTION_KEY: encryptionKey } as Env;
});

after(async () => { await runtime?.dispose(); });

async function addUser(ownerId: string) {
  await env.DB.prepare('UPDATE user_settings SET auto_enabled = 0').run();
  await env.DB.prepare('INSERT INTO users(id, username, password_hash, role, disabled, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(ownerId, ownerId, 'not-a-real-login-hash', 'member', 0, new Date().toISOString()).run();
  await env.DB.prepare('INSERT INTO user_settings(owner_id, auto_enabled, daily_hour) VALUES (?, ?, ?)')
    .bind(ownerId, 1, 9).run();
}

async function addSite(ownerId: string, siteId: string, url = 'https://xingchiapi.com', createdAt = new Date().toISOString()): Promise<SiteRow> {
  const credential = await encryptCredential({ kind: 'bearer', value: `test-token-${siteId}` }, siteId, encryptionKey);
  await env.DB.prepare('INSERT INTO sites(id, owner_id, name, url, mode, adapter, credential, credential_kind, auto_enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(siteId, ownerId, siteId, url, 'checkin', 'sub2api', credential, 'bearer', 1, createdAt).run();
  return (await env.DB.prepare('SELECT * FROM sites WHERE id = ? AND owner_id = ?').bind(siteId, ownerId).first<SiteRow>())!;
}

async function addRun(site: SiteRow, id: string, trigger: 'manual' | 'scheduled', status: string, startedAt: number, day: string) {
  await env.DB.prepare('INSERT INTO runs(id, owner_id, site_id, site_name, trigger, status, message, started_at, finished_at, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, site.owner_id, site.id, site.name, trigger, status, status, new Date(startedAt).toISOString(), null, day).run();
}

function dailyRunTime(day = localDay()) {
  return Date.parse(`${day}T09:00:00+08:00`);
}

test('scheduled OmniAI accepts a string amount and stores a confirmed success', async () => {
  const ownerId = 'scheduler-omniai-owner';
  await addUser(ownerId);
  const site = await addSite(ownerId, 'scheduler-omniai-site', 'https://sub.omniai.cc');
  let confirmed = false;
  const requests: string[] = [];
  const balanceRefreshLockTokens: (string | null)[] = [];
  const checkinLockTokens: (string | null)[] = [];
  const upstream = mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = new URL(String(input)).pathname;
    requests.push(`${method} ${path}`);
    if (path === '/api/v1/auth/me') balanceRefreshLockTokens.push((await env.DB.prepare('SELECT token FROM execution_locks WHERE site_id = ?').bind(site.id).first<{ token: string }>())?.token ?? null);
    if (path === '/api/checkin/status') checkinLockTokens.push((await env.DB.prepare('SELECT token FROM execution_locks WHERE site_id = ?').bind(site.id).first<{ token: string }>())?.token ?? null);
    if (method === 'POST') {
      confirmed = true;
      return Response.json({ code: 0, data: { amount: '418.00000000', checked_in: true } });
    }
    if (path === '/api/v1/auth/me') return Response.json({ code: 0, data: { balance: 42.5 } });
    return Response.json({ code: 0, data: { enabled: true, checked_in: confirmed, reward: 1 } });
  });
  const start = dailyRunTime();
  let now = start;
  const clock = mock.method(Date, 'now', () => now);
  try {
    await runScheduled(env, now);
    const run = await env.DB.prepare('SELECT status, trigger, balance_before_value, balance_before_currency FROM runs WHERE owner_id = ? AND site_id = ?').bind(ownerId, site.id).first();
    assert.deepEqual({ status: run?.status, trigger: run?.trigger }, { status: 'success', trigger: 'scheduled' });
    assert.ok(balanceRefreshLockTokens[0]);
    assert.equal(balanceRefreshLockTokens[0], checkinLockTokens[0]);
    assert.equal(balanceRefreshLockTokens[1], balanceRefreshLockTokens[0]);
    assert.deepEqual({ value: run?.balance_before_value, currency: run?.balance_before_currency }, { value: 42.5, currency: 'USD' });
    assert.deepEqual(requests, ['GET /api/v1/auth/me', 'GET /api/checkin/status', 'POST /api/checkin', 'GET /api/checkin/status', 'GET /api/v1/auth/me']);

    now += 60 * 60 * 1000;
    await runScheduled(env, now);
    assert.equal(upstream.mock.callCount(), 5);
  } finally {
    clock.mock.restore();
    upstream.mock.restore();
  }
});

test('pausing or postponing the schedule during the pre-check prevents a claim', async () => {
  for (const [enabled, hour] of [[0, 9], [1, 10]]) {
    const ownerId = 'reschedule-' + enabled;
    await addUser(ownerId);
    const site = await addSite(ownerId, ownerId + '-site');
    const upstream = mock.method(globalThis, 'fetch', async () => {
      await env.DB.prepare('UPDATE user_settings SET auto_enabled = ?, daily_hour = ? WHERE owner_id = ?').bind(enabled, hour, ownerId).run();
      return Response.json({ code: 0, data: { balance: 42.5 } });
    });
    try {
      await runScheduled(env, dailyRunTime());
      assert.equal(upstream.mock.callCount(), 1);
      assert.equal(await env.DB.prepare('SELECT id FROM runs WHERE site_id = ?').bind(site.id).first(), null);
    } finally {
      upstream.mock.restore();
    }
  }
});

test('a confirmed password challenge pauses scheduling until a successful balance recheck', async () => {
  const ownerId = 'verification-owner';
  await addUser(ownerId);
  const site = await addSite(ownerId, 'verification-site');
  const credential = await encryptCredential({ kind: 'password', username: 'demo', password: 'demo-password', value: '' }, site.id, encryptionKey);
  await env.DB.prepare("UPDATE sites SET credential_kind = 'password', credential = ? WHERE id = ?").bind(credential, site.id).run();
  await env.DB.prepare("INSERT INTO site_balances(site_id, owner_id, status, message, checked_at) VALUES (?, ?, 'needs_action', ?, ?)")
    .bind(site.id, ownerId, loginChallenges.twoFactor, new Date().toISOString()).run();
  const upstream = mock.method(globalThis, 'fetch', async (input: unknown) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/auth/login')) return Response.json({ code: 0, data: { access_token: 'temporary' } });
    if (path.endsWith('/auth/me')) return Response.json({ code: 0, data: { balance: 12 } });
    return Response.json({ code: 0, data: { claimed_today: true } });
  });
  try {
    await runScheduled(env, dailyRunTime());
    assert.equal(upstream.mock.callCount(), 0);
    await env.DB.prepare("UPDATE site_balances SET status = 'success', message = '已更新', value = 12, currency = 'USD' WHERE site_id = ?").bind(site.id).run();
    await runScheduled(env, dailyRunTime());
    assert.deepEqual(upstream.mock.calls.map(call => new URL(String(call.arguments[0])).pathname), [
      '/api/v1/auth/login', '/api/v1/auth/me', '/api/v1/user/checkin', '/api/v1/auth/me',
    ]);
  } finally {
    upstream.mock.restore();
  }
});

test('scheduled failures retry hourly, ignore manual failures, and stop after three daily attempts', async () => {
  const ownerId = 'scheduler-retry-owner';
  await addUser(ownerId);
  const site = await addSite(ownerId, 'scheduler-retry-site');
  const start = dailyRunTime();
  const day = localDay(new Date(start));
  await addRun(site, 'scheduler-manual-failure', 'manual', 'failed', start - 60 * 60 * 1000, day);
  const upstream = mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ code: 1 }, { status: 503 });
    return Response.json({ code: 0, data: { claimed_today: false, enabled: true, reward: 1 } });
  });
  let now = start;
  const clock = mock.method(Date, 'now', () => now);
  try {
    await runScheduled(env, now);
    assert.equal(upstream.mock.callCount(), 3);
    now += 30 * 60 * 1000;
    await runScheduled(env, now);
    assert.equal(upstream.mock.callCount(), 3);

    now += 30 * 60 * 1000;
    await runScheduled(env, now);
    assert.equal(upstream.mock.callCount(), 6);
    now += 60 * 60 * 1000;
    await runScheduled(env, now);
    assert.equal(upstream.mock.callCount(), 9);
    now += 60 * 60 * 1000;
    await runScheduled(env, now);
    assert.equal(upstream.mock.callCount(), 9);

    const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM runs WHERE owner_id = ? AND site_id = ? AND trigger = 'scheduled' AND day = ?")
      .bind(ownerId, site.id, day).first<{ count: number }>();
    assert.equal(count?.count, 3);
  } finally {
    clock.mock.restore();
    upstream.mock.restore();
  }
});

test('scheduled needs_auth and needs_action results stop further automatic attempts', async () => {
  for (const [ownerId, siteId, responseStatus, expectedStatus] of [
    ['scheduler-auth-owner', 'scheduler-auth-site', 401, 'needs_auth'],
    ['scheduler-action-owner', 'scheduler-action-site', 403, 'needs_action'],
  ] as const) {
    await addUser(ownerId);
    const site = await addSite(ownerId, siteId);
    let now = dailyRunTime();
    const clock = mock.method(Date, 'now', () => now);
    const upstream = mock.method(globalThis, 'fetch', async () => Response.json({ code: 1 }, { status: responseStatus }));
    try {
      await runScheduled(env, now);
      const run = await env.DB.prepare('SELECT status FROM runs WHERE owner_id = ? AND site_id = ?').bind(ownerId, site.id).first<{ status: string }>();
      assert.equal(run?.status, expectedStatus);
      const requestsAfterFirstAttempt = upstream.mock.callCount();
      now += 60 * 60 * 1000;
      await runScheduled(env, now);
      assert.equal(upstream.mock.callCount(), requestsAfterFirstAttempt);
    } finally {
      clock.mock.restore();
      upstream.mock.restore();
    }
  }
});

test('a scheduled attempt retries an interrupted run after its lock expires', async () => {
  const ownerId = 'scheduler-interrupted-owner';
  await addUser(ownerId);
  const site = await addSite(ownerId, 'scheduler-interrupted-site');
  const start = dailyRunTime();
  const day = localDay(new Date(start));
  await addRun(site, 'scheduler-interrupted-run', 'scheduled', 'running', start - 60 * 60 * 1000, day);
  const upstream = mock.method(globalThis, 'fetch', async (_input: unknown, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ code: 0, data: { status: { claimed_today: true } } });
    return Response.json({ code: 0, data: { claimed_today: false, enabled: true, reward: 1 } });
  });
  const clock = mock.method(Date, 'now', () => start);
  try {
    await runScheduled(env, start);
    const rows = await env.DB.prepare("SELECT status FROM runs WHERE owner_id = ? AND site_id = ? AND trigger = 'scheduled' ORDER BY rowid")
      .bind(ownerId, site.id).all<{ status: string }>();
    assert.deepEqual(rows.results.map((row) => row.status), ['running', 'success']);
  } finally {
    clock.mock.restore();
    upstream.mock.restore();
  }
});

test('a delayed schedule from yesterday does not execute after the day changes', async () => {
  const ownerId = 'scheduler-old-day-owner';
  await addUser(ownerId);
  const site = await addSite(ownerId, 'scheduler-old-day-site');
  const today = localDay();
  const yesterday = localDay(new Date(dailyRunTime(today) - 24 * 60 * 60 * 1000));
  const staleTime = dailyRunTime(yesterday);
  const upstream = mock.method(globalThis, 'fetch', async () => Response.json({ code: 0, data: { claimed_today: true } }));
  const clock = mock.method(Date, 'now', () => dailyRunTime(today));
  try {
    await runScheduled(env, staleTime);
    const run = await env.DB.prepare('SELECT id FROM runs WHERE owner_id = ? AND site_id = ?').bind(ownerId, site.id).first();
    assert.equal(run, null);
    assert.equal(upstream.mock.callCount(), 0);
  } finally {
    clock.mock.restore();
    upstream.mock.restore();
  }
});

test('a site exception does not stop the remaining scheduled sites', async () => {
  const ownerId = 'scheduler-isolation-owner';
  await addUser(ownerId);
  const first = await addSite(ownerId, 'scheduler-isolation-first', 'https://xingchiapi.com', '2000-01-01T00:00:00.000Z');
  const second = await addSite(ownerId, 'scheduler-isolation-second', 'https://xingchiapi.com', '2001-01-01T00:00:00.000Z');
  let failFirstAccountLookup = true;
  const database = new Proxy(env.DB, {
    get(target, property) {
      if (property === 'prepare') {
        return (query: string) => {
          if (failFirstAccountLookup && query === 'SELECT disabled FROM users WHERE id = ?') {
            return { bind: () => ({ first: async () => { failFirstAccountLookup = false; throw new Error('simulated database failure'); } }) };
          }
          return target.prepare(query);
        };
      }
      return Reflect.get(target, property, target);
    },
  });
  const upstream = mock.method(globalThis, 'fetch', async () => Response.json({ code: 0, data: { claimed_today: true } }));
  const clock = mock.method(Date, 'now', () => dailyRunTime());
  try {
    await runScheduled({ ...env, DB: database } as Env, dailyRunTime());
    const firstRun = await env.DB.prepare('SELECT id FROM runs WHERE owner_id = ? AND site_id = ?').bind(ownerId, first.id).first();
    const secondRun = await env.DB.prepare('SELECT status FROM runs WHERE owner_id = ? AND site_id = ?').bind(ownerId, second.id).first<{ status: string }>();
    assert.equal(firstRun, null);
    assert.equal(secondRun?.status, 'already');
  } finally {
    clock.mock.restore();
    upstream.mock.restore();
  }
});
