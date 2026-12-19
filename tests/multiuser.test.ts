import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, mock, test } from 'node:test';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { encryptCredential } from '../src/worker/security.ts';
import { runCheckins, runScheduled, runSite } from '../src/worker/runner.ts';
import { getDashboard, getRunHistoryPage, getSettings, getSite } from '../src/worker/store.ts';
import { localDay } from '../src/worker/sites.ts';
import type { Env } from '../src/worker/types.ts';

let runtime: Miniflare;
let env: Env;
const encryptionKey = Buffer.alloc(32, 7).toString('base64');

async function applyMigration(database: D1Database, filename: string) {
  const sql = await readFile(`migrations/${filename}`, 'utf8');
  const statements = sql.split(';').map((statement) => statement.trim()).filter(Boolean);
  await database.batch(statements.map((statement) => database.prepare(statement)));
}

before(async () => {
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: 'export default { fetch() { return new Response("ok"); } };',
    compatibilityDate: '2026-06-01',
    d1Databases: ['DB', 'LEGACY_DB'],
  }));
  const database = await runtime.getD1Database('DB');
  for (const filename of (await readdir('migrations')).filter((name) => name.endsWith('.sql')).sort()) {
    await applyMigration(database, filename);
  }
  env = { DB: database, ENCRYPTION_KEY: encryptionKey } as Env;
});

after(async () => { await runtime?.dispose(); });

async function addUser(id: string, hour = 9, automatic = false, disabled = false) {
  await env.DB.prepare('INSERT INTO users(id, username, password_hash, role, disabled, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, id, 'not-a-real-login-hash', 'member', Number(disabled), new Date().toISOString()).run();
  await env.DB.prepare('INSERT INTO user_settings(owner_id, auto_enabled, daily_hour) VALUES (?, ?, ?)')
    .bind(id, Number(automatic), hour).run();
}

async function addSite(id: string, ownerId: string, withCredential = false, automatic = false) {
  const credential = withCredential ? await encryptCredential({ kind: 'bearer', value: `test-token-${id}` }, id, encryptionKey) : null;
  await env.DB.prepare('INSERT INTO sites(id, owner_id, name, url, mode, adapter, credential, auto_enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, ownerId, `${ownerId} private site`, 'https://xingchiapi.com', 'checkin', 'sub2api', credential, Number(automatic), new Date().toISOString()).run();
  return (await getSite(env, id, ownerId))!;
}

async function addHistory(id: string, siteId: string, ownerId: string, status = 'success') {
  await env.DB.prepare('INSERT INTO runs(id, owner_id, site_id, site_name, trigger, status, message, started_at, finished_at, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, ownerId, siteId, `${ownerId} private history`, 'manual', status, `${ownerId} private message`, new Date().toISOString(), new Date().toISOString(), localDay()).run();
}

test('multiuser migration preserves existing encrypted credentials, custom protocols, historical runs and schedule settings', async () => {
  const legacy = await runtime.getD1Database('LEGACY_DB');
  await applyMigration(legacy, '0001_initial.sql');
  await applyMigration(legacy, '0002_custom_checkins.sql');
  const encrypted = await encryptCredential({ kind: 'bearer', value: 'migration-private-value' }, 'xingchi', encryptionKey);
  await legacy.prepare('UPDATE sites SET credential = ?, credential_kind = ?, auto_enabled = 1, checkin_config = ? WHERE id = ?')
    .bind(encrypted, 'bearer', JSON.stringify({ protocol: 'sub2api' }), 'xingchi').run();
  await legacy.prepare('UPDATE settings SET auto_enabled = 1, daily_hour = 17 WHERE id = 1').run();
  await legacy.prepare('INSERT INTO runs(id, site_id, site_name, trigger, status, message, started_at, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind('legacy-run', 'xingchi', 'Legacy site', 'manual', 'success', 'Legacy reward confirmed', '2026-12-14T00:00:00Z', '2026-12-14').run();
  const beforeSites = (await legacy.prepare('SELECT * FROM sites ORDER BY rowid').all()).results;
  const beforeRuns = (await legacy.prepare('SELECT * FROM runs ORDER BY rowid').all()).results;
  await applyMigration(legacy, '0003_multiuser.sql');
  const afterSites = (await legacy.prepare('SELECT * FROM sites ORDER BY rowid').all()).results;
  const afterRuns = (await legacy.prepare('SELECT * FROM runs ORDER BY rowid').all()).results;
  assert.deepEqual(afterSites, beforeSites.map((site) => ({ ...site, owner_id: 'owner' })));
  assert.deepEqual(afterRuns, beforeRuns.map((run) => ({ ...run, owner_id: 'owner' })));
  const owner = await legacy.prepare('SELECT username, password_hash, role, disabled, session_version FROM users WHERE id = ?').bind('owner').first();
  assert.deepEqual({ ...owner }, { username: 'admin', password_hash: null, role: 'admin', disabled: 0, session_version: 1 });
  assert.deepEqual(await getSettings({ DB: legacy } as Env), { autoEnabled: true, dailyHour: 17, timeZone: 'Asia/Shanghai' });

  await legacy.prepare('INSERT INTO sites(id, owner_id, name, url, mode, adapter, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind('existing-keyruo', 'owner', '自定义收藏名', 'https://keyruo.com/', 'bookmark', 'none', '2026-01-01T00:00:00Z').run();
  const existing = (await legacy.prepare('SELECT * FROM sites ORDER BY rowid').all()).results;
  await applyMigration(legacy, '0004_default_sites.sql');
  const defaults = (await legacy.prepare('SELECT * FROM sites ORDER BY rowid').all()).results;
  assert.equal(defaults.length, 9);
  for (const site of existing) assert.deepEqual(defaults.find((value) => value.id === site.id), site);
  for (const url of ['https://jarvisai.to', 'https://keyruo.com', 'https://sub.kunsubapi.com']) {
    assert.equal(defaults.filter((site) => String(site.url).replace(/\/$/, '') === url).length, 1);
  }
});

test('site lookup, dashboard histories, execution locks and automatic settings remain within each owner', async () => {
  await addUser('alice', 7, true);
  await addUser('bob', 15, false);
  const alice = await addSite('alice-site', 'alice');
  const bob = await addSite('bob-site', 'bob');
  await addHistory('alice-history', alice.id, 'alice');
  await addHistory('bob-history', bob.id, 'bob');
  await addHistory('bob-deleted-history', 'bob-deleted-site', 'bob');
  await env.DB.prepare('INSERT INTO execution_locks(site_id, token, expires_at) VALUES (?, ?, ?)')
    .bind(bob.id, 'bob-only-lock', Date.now() + 60000).run();
  assert.equal(await getSite(env, bob.id, 'alice'), null);
  assert.equal(await getSite(env, alice.id, 'bob'), null);
  assert.equal(await getSite(env, alice.id), null);
  const aliceDashboard = await getDashboard(env, 'alice');
  const bobDashboard = await getDashboard(env, 'bob');
  const ownerDashboard = await getDashboard(env);
  assert.deepEqual(aliceDashboard.sites.map((site) => site.id), [alice.id]);
  assert.deepEqual(aliceDashboard.runs.map((run) => run.id), ['alice-history']);
  assert.equal(aliceDashboard.sites[0].status, 'success');
  assert.equal(bobDashboard.sites[0].status, 'running');
  assert.ok(bobDashboard.runs.some((run) => run.id === 'bob-deleted-history'));
  assert.equal(aliceDashboard.settings.dailyHour, 7);
  assert.equal(bobDashboard.settings.dailyHour, 15);
  assert.equal(bobDashboard.settings.autoEnabled, false);
  assert.deepEqual(await getRunHistoryPage(env, 'alice', 100, 'bob-history'), null);
  const aliceHistoryPage = await getRunHistoryPage(env, 'alice', 100, 'alice-history');
  assert.deepEqual(aliceHistoryPage?.runs, []);
  assert.equal(aliceHistoryPage?.hasMore, false);
  assert.ok(!JSON.stringify(aliceDashboard).includes('bob'));
  assert.ok(!JSON.stringify(bobDashboard).includes('alice'));
  assert.ok(!JSON.stringify(ownerDashboard).includes('alice'));
  assert.ok(!JSON.stringify(ownerDashboard).includes('bob'));
  assert.equal(ownerDashboard.sites.length, 9);
});

test('manual execution ignores other users site IDs and deduplicates only the owner site', async () => {
  await addUser('manual-a');
  await addUser('manual-b');
  const first = await addSite('manual-a-site', 'manual-a', true);
  const second = await addSite('manual-b-site', 'manual-b', true);
  const upstream = mock.method(globalThis, 'fetch', async () => Response.json({ code: 0, data: { claimed_today: true } }));
  try {
    assert.deepEqual(await runCheckins(env, 'manual', [second.id], 'manual-a'), { results: [] });
    const invalid = await runSite(env, { ...second, owner_id: 'manual-a' }, 'manual');
    assert.equal(invalid.status, 'failed');
    assert.equal(upstream.mock.callCount(), 0);
    assert.equal((await runCheckins(env, 'manual', [first.id], 'manual-a')).results[0].status, 'already');
    assert.equal((await runCheckins(env, 'manual', [second.id], 'manual-b')).results[0].status, 'already');
    assert.equal(upstream.mock.callCount(), 6);
    assert.equal((await runCheckins(env, 'manual', [first.id], 'manual-a')).results[0].status, 'already');
    assert.equal(upstream.mock.callCount(), 6, 'a completed day does not trigger another balance request');
    const stored = await env.DB.prepare('SELECT owner_id, site_id FROM runs WHERE site_id IN (?, ?) ORDER BY site_id').bind(first.id, second.id).all();
    assert.deepEqual(stored.results.map((row) => ({ ...row })), [
      { owner_id: 'manual-a', site_id: first.id }, { owner_id: 'manual-b', site_id: second.id },
    ]);
  } finally {
    upstream.mock.restore();
  }
});

test('scheduled runs use each active account own Shanghai hour and disable inactive accounts', async () => {
  await addUser('schedule-early', 9, true);
  await addUser('schedule-late', 11, true);
  await addUser('schedule-disabled', 9, true, true);
  await addUser('schedule-off', 9, false);
  const early = await addSite('schedule-early-site', 'schedule-early', true, true);
  const late = await addSite('schedule-late-site', 'schedule-late', true, true);
  const disabled = await addSite('schedule-disabled-site', 'schedule-disabled', true, true);
  await addSite('schedule-off-site', 'schedule-off', true, true);
  const calls: string[] = [];
  const upstream = mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
    calls.push(new Headers(init?.headers).get('Authorization') ?? '');
    if (new URL(String(input)).pathname === '/api/v1/auth/me') return Response.json({ code: 0, data: { balance: 25 } });
    return Response.json({ code: 0, data: { claimed_today: true } });
  });
  const day = localDay();
  try {
    await runScheduled(env, Date.parse(`${day}T08:00:00+08:00`));
    assert.deepEqual(calls, []);
    await runScheduled(env, Date.parse(`${day}T09:00:00+08:00`));
    assert.deepEqual(calls, [`Bearer test-token-${early.id}`, `Bearer test-token-${early.id}`, `Bearer test-token-${early.id}`]);
    await runScheduled(env, Date.parse(`${day}T10:00:00+08:00`));
    assert.equal(calls.length, 3);
    await runScheduled(env, Date.parse(`${day}T11:00:00+08:00`));
    assert.deepEqual(calls, [
      `Bearer test-token-${early.id}`, `Bearer test-token-${early.id}`, `Bearer test-token-${early.id}`,
      `Bearer test-token-${late.id}`, `Bearer test-token-${late.id}`, `Bearer test-token-${late.id}`,
    ]);
    await runScheduled(env, Date.parse(`${day}T12:00:00+08:00`));
    assert.equal(calls.length, 6);
    const blocked = await runSite(env, disabled, 'manual');
    assert.equal(blocked.status, 'failed');
    assert.equal(calls.length, 6);
    const disabledRuns = await env.DB.prepare('SELECT COUNT(*) AS count FROM runs WHERE owner_id = ?').bind('schedule-disabled').first<{ count: number }>();
    assert.equal(disabledRuns?.count, 0);
    const earlyRuns = (await getDashboard(env, 'schedule-early')).runs;
    const lateRuns = (await getDashboard(env, 'schedule-late')).runs;
    assert.equal(earlyRuns.length, 1);
    assert.equal(lateRuns.length, 1);
    assert.equal(earlyRuns[0].siteId, early.id);
    assert.equal(lateRuns[0].siteId, late.id);
    assert.equal(earlyRuns[0].balanceBefore?.value, 25);
    assert.equal(lateRuns[0].balanceBefore?.value, 25);
  } finally {
    upstream.mock.restore();
  }
});
