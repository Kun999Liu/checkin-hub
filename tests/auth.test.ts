import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { createSession, verifyPassword } from '../src/worker/security.ts';
import type { UserRow } from '../src/worker/types.ts';
import { defaultSites } from '../src/shared/default-sites.ts';

let runtime: Miniflare;
let administratorCookie = '';
let aliceCookie = '';
let bobCookie = '';
let aliceId = '';
let bobId = '';
let aliceSiteId = '';
let bobSiteId = '';
const origin = 'https://checkin.test';
const administratorPassword = 'legacy-owner-password-'.repeat(8);
const memberPassword = 'initial-member-password';
const secret = 's'.repeat(40);

before(async () => {
  const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
  const bundle = await build({ entryPoints: ['src/worker/index.ts'], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022' });
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags ?? [],
    d1Databases: ['DB'],
    bindings: { ADMIN_PASSWORD: administratorPassword, SESSION_SECRET: secret, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') },
  }));
  const database = await runtime.getD1Database('DB');
  for (const name of (await readdir('migrations')).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = await readFile(`migrations/${name}`, 'utf8');
    await database.batch(sql.split(';').map((part) => part.trim()).filter(Boolean).map((part) => database.prepare(part)));
  }
});

after(async () => { await runtime?.dispose(); });

function request(path: string, method = 'GET', body?: unknown, cookie = administratorCookie, expectedUserId?: string) {
  return runtime.dispatchFetch(`${origin}${path}`, {
    method, headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', ...(expectedUserId ? { 'X-Checkin-User': expectedUserId } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function cookieFrom(response: Response): string {
  assert.ok(response.headers.get('Set-Cookie'));
  return response.headers.get('Set-Cookie')!.split(';')[0];
}

async function login(username: string, password: string): Promise<string> {
  const response = await request('/api/session', 'POST', { username, password }, '');
  assert.equal(response.status, 200);
  return cookieFrom(response as unknown as Response);
}

test('identity login preserves a legacy owner password over 128 characters and rejects pre-upgrade anonymous-identity sessions', async () => {
  assert.ok(administratorPassword.length > 128);
  assert.deepEqual(await (await request('/api/session', 'GET', undefined, '')).json(), { configured: true, authenticated: false, user: null });
  const legacyCookie = `checkin_session=${await createSession(secret)}`;
  assert.equal((await request('/api/dashboard', 'GET', undefined, legacyCookie)).status, 401);
  assert.deepEqual(await (await request('/api/session', 'GET', undefined, legacyCookie)).json(), { configured: true, authenticated: false, user: null });
  administratorCookie = await login('admin', administratorPassword);
  assert.deepEqual(await (await request('/api/session')).json(), { configured: true, authenticated: true, user: { id: 'owner', username: 'admin', role: 'admin' } });
  const dashboard: any = await (await request('/api/dashboard')).json();
  assert.equal(dashboard.sites.length, 9);
  const database = await runtime.getD1Database('DB');
  const owner = await database.prepare("SELECT * FROM users WHERE id = 'owner'").first<UserRow>();
  assert.equal(owner?.password_hash, null);
});

test('only administrators create members with salted passwords and independent default websites', async () => {
  assert.equal((await request('/api/sites/xingchi/credentials', 'PUT', { kind: 'bearer', value: 'owner-private-token' })).status, 200);
  assert.equal((await request('/api/sites/xingchi', 'PUT', { autoEnabled: true })).status, 200);
  assert.equal((await request('/api/settings', 'PUT', { autoEnabled: true, dailyHour: 20 })).status, 200);
  for (const username of ['Alice', 'ab', 'a name', 'a'.repeat(33)]) {
    assert.equal((await request('/api/users', 'POST', { username, password: memberPassword })).status, 400);
  }
  assert.equal((await request('/api/users', 'POST', { username: 'short-password', password: 'short' })).status, 400);
  assert.equal((await request('/api/users', 'POST', { username: 'long-password', password: 'x'.repeat(129) })).status, 400);
  const alice = await request('/api/users', 'POST', { username: 'alice', password: memberPassword });
  assert.equal(alice.status, 201);
  aliceId = (await alice.json() as { id: string }).id;
  const bob = await request('/api/users', 'POST', { username: 'bob', password: memberPassword });
  assert.equal(bob.status, 201);
  bobId = (await bob.json() as { id: string }).id;
  assert.equal((await request('/api/users', 'POST', { username: 'alice', password: memberPassword })).status, 409);
  const database = await runtime.getD1Database('DB');
  const users = await database.prepare("SELECT * FROM users WHERE role = 'member' ORDER BY username").all<UserRow>();
  assert.equal(users.results.length, 2);
  assert.notEqual(users.results[0].password_hash, users.results[1].password_hash);
  for (const user of users.results) {
    assert.ok(user.password_hash && !user.password_hash.includes(memberPassword));
    assert.equal(await verifyPassword(memberPassword, user.password_hash), true);
  }
  const settings = await database.prepare('SELECT owner_id FROM user_settings').all();
  assert.equal(settings.results.length, 3);
  const seededRows = await database.prepare('SELECT owner_id, COUNT(*) AS count FROM sites GROUP BY owner_id').all<{ owner_id: string; count: number }>();
  assert.deepEqual(new Set(seededRows.results.map((row) => row.count)), new Set([9]));
  assert.equal(seededRows.results.length, 3);
  aliceCookie = await login('alice', memberPassword);
  bobCookie = await login('bob', memberPassword);
  for (const cookie of [aliceCookie, bobCookie]) {
    const dashboard: any = await (await request('/api/dashboard', 'GET', undefined, cookie)).json();
    assert.equal(dashboard.sites.length, 9);
    assert.deepEqual(dashboard.sites.map((site: any) => ({ name: site.name, url: site.url, mode: site.mode, adapter: site.adapter, checkinConfig: site.checkinConfig })), defaultSites);
    assert.ok(dashboard.sites.every((site: any) => site.enabled && !site.autoEnabled && !site.credentialConfigured && site.credentialKind === null));
    assert.equal(new Set(dashboard.sites.map((site: any) => site.id)).size, 9);
    assert.deepEqual(dashboard.runs, []);
    assert.equal(dashboard.settings.autoEnabled, false);
    assert.equal(dashboard.settings.dailyHour, 9);
    assert.equal((await request('/api/users', 'GET', undefined, cookie)).status, 403);
    assert.equal((await request('/api/users', 'POST', { username: 'hacker', password: memberPassword }, cookie)).status, 403);
    assert.equal((await request(`/api/users/${bobId}`, 'PUT', { disabled: true }, cookie)).status, 403);
  }
  const ownerSite = await database.prepare('SELECT credential, auto_enabled FROM sites WHERE id = ? AND owner_id = ?').bind('xingchi', 'owner').first<{ credential: string; auto_enabled: number }>();
  assert.ok(ownerSite?.credential);
  assert.equal(ownerSite.auto_enabled, 1);
  const memberCredentials = await database.prepare('SELECT COUNT(*) AS count FROM sites WHERE owner_id IN (?, ?) AND credential IS NOT NULL').bind(aliceId, bobId).first<{ count: number }>();
  assert.equal(memberCredentials?.count, 0);
  assert.equal((await request('/api/users/owner', 'PUT', { disabled: true })).status, 403);
  assert.equal((await request('/api/users/owner', 'PUT', { password: memberPassword })).status, 403);
  const listingText = await (await request('/api/users')).text();
  assert.ok(!listingText.includes('password_hash') && !listingText.includes('pbkdf2') && !listingText.includes('session_version'));
  const listing = JSON.parse(listingText);
  assert.equal(listing.users.length, 3);
  assert.ok(listing.users.every((user: any) => typeof user.disabled === 'boolean' && typeof user.createdAt === 'string'));
});

test('site administration, credentials, check-ins, history and schedule settings stay within the signed-in owner', async () => {
  const body = { name: '个人签到站', url: 'https://personal.example.com', mode: 'checkin', checkinConfig: { protocol: 'newapi' } };
  const aliceCreated = await request('/api/sites', 'POST', body, aliceCookie);
  assert.equal(aliceCreated.status, 201);
  aliceSiteId = (await aliceCreated.json() as { id: string }).id;
  const bobCreated = await request('/api/sites', 'POST', body, bobCookie);
  assert.equal(bobCreated.status, 201);
  bobSiteId = (await bobCreated.json() as { id: string }).id;
  for (const cookie of [bobCookie, administratorCookie]) {
    assert.equal((await request(`/api/sites/${aliceSiteId}`, 'PUT', { name: '越权编辑' }, cookie)).status, 404);
    assert.equal((await request(`/api/sites/${aliceSiteId}`, 'DELETE', undefined, cookie)).status, 404);
    assert.equal((await request(`/api/sites/${aliceSiteId}/credentials`, 'PUT', { kind: 'bearer', value: 'cross-owner-token' }, cookie)).status, 404);
    assert.equal((await request(`/api/sites/${aliceSiteId}/credentials`, 'DELETE', undefined, cookie)).status, 404);
    assert.equal((await request('/api/checkin', 'POST', { siteIds: [aliceSiteId] }, cookie)).status, 404);
  }
  assert.equal((await request('/api/checkin', 'POST', { siteIds: [aliceSiteId, bobSiteId] }, aliceCookie)).status, 404);
  const aliceRuns: any = await (await request('/api/checkin', 'POST', {}, aliceCookie)).json();
  assert.equal(aliceRuns.results.length, 6);
  assert.ok(aliceRuns.results.some((run: any) => run.siteId === aliceSiteId));
  assert.ok(aliceRuns.results.every((run: any) => run.status === 'needs_auth'));
  assert.equal((await request('/api/settings', 'PUT', { autoEnabled: true, dailyHour: 18 }, aliceCookie)).status, 200);
  const aliceDashboard: any = await (await request('/api/dashboard', 'GET', undefined, aliceCookie)).json();
  const bobDashboard: any = await (await request('/api/dashboard', 'GET', undefined, bobCookie)).json();
  assert.equal(aliceDashboard.ownerId, aliceId);
  assert.equal(bobDashboard.ownerId, bobId);
  assert.equal(aliceDashboard.sites.length, 10);
  assert.ok(aliceDashboard.sites.some((site: any) => site.id === aliceSiteId));
  assert.ok(!aliceDashboard.sites.some((site: any) => site.id === bobSiteId));
  assert.deepEqual(new Set(aliceRuns.results.map((run: any) => run.siteId)), new Set(aliceDashboard.sites.filter((site: any) => site.mode !== 'bookmark').map((site: any) => site.id)));
  assert.equal(aliceDashboard.runs.length, 6);
  assert.ok(aliceDashboard.runs.every((run: any) => aliceDashboard.sites.some((site: any) => site.id === run.siteId)));
  assert.equal(aliceDashboard.settings.dailyHour, 18);
  assert.equal(aliceDashboard.settings.autoEnabled, true);
  assert.equal(bobDashboard.sites.length, 10);
  assert.ok(bobDashboard.sites.some((site: any) => site.id === bobSiteId));
  assert.ok(!bobDashboard.sites.some((site: any) => site.id === aliceSiteId));
  assert.ok(bobDashboard.sites.every((site: any) => !aliceDashboard.sites.some((other: any) => other.id === site.id)));
  assert.deepEqual(bobDashboard.runs, []);
  assert.equal(bobDashboard.settings.autoEnabled, false);
  assert.equal(bobDashboard.settings.dailyHour, 9);
  const database = await runtime.getD1Database('DB');
  const rows = await database.prepare('SELECT owner_id FROM sites WHERE id IN (?, ?) ORDER BY owner_id').bind(aliceSiteId, bobSiteId).all<{ owner_id: string }>();
  assert.deepEqual(new Set(rows.results.map((row) => row.owner_id)), new Set([aliceId, bobId]));
});

test('stale tabs cannot read or mutate a different account after the shared browser cookie changes', async () => {
  const before = await (await request('/api/dashboard', 'GET', undefined, bobCookie, bobId)).json();
  for (const [path, method, body] of [
    ['/api/dashboard', 'GET', undefined],
    ['/api/session', 'DELETE', undefined],
    ['/api/sites', 'POST', { name: '旧标签页创建', url: 'https://stale.example.com', mode: 'bookmark' }],
    ['/api/settings', 'PUT', { dailyHour: 23, autoEnabled: true }],
    ['/api/checkin', 'POST', {}],
    ['/api/account/password', 'PUT', { currentPassword: memberPassword, newPassword: 'stale-tab-new-password' }],
  ] as const) {
    const response = await request(path, method, body, bobCookie, aliceId);
    assert.equal(response.status, 409);
    assert.equal((await response.json() as { code: string }).code, 'ACCOUNT_CHANGED');
  }
  assert.equal((await request('/api/users', 'POST', { username: 'stale-created', password: memberPassword }, administratorCookie, aliceId)).status, 409);
  assert.deepEqual(await (await request('/api/dashboard', 'GET', undefined, bobCookie, bobId)).json(), before);
  assert.equal((await request('/api/session', 'POST', { username: 'bob', password: memberPassword }, '')).status, 200);
});

test('administrator resets and disable changes revoke all existing member sessions without affecting others', async () => {
  const resetPassword = 'administrator-reset-password';
  const oldCookie = aliceCookie;
  assert.equal((await request(`/api/users/${aliceId}`, 'PUT', { password: resetPassword })).status, 200);
  assert.equal((await request('/api/dashboard', 'GET', undefined, oldCookie)).status, 401);
  assert.deepEqual(await (await request('/api/session', 'GET', undefined, oldCookie)).json(), { configured: true, authenticated: false, user: null });
  assert.equal((await request('/api/session', 'POST', { username: 'alice', password: memberPassword }, '')).status, 401);
  aliceCookie = await login('alice', resetPassword);
  assert.equal((await request(`/api/users/${aliceId}`, 'PUT', { disabled: true })).status, 200);
  assert.equal((await request('/api/dashboard', 'GET', undefined, aliceCookie)).status, 401);
  assert.equal((await request('/api/session', 'POST', { username: 'alice', password: resetPassword }, '')).status, 401);
  assert.equal((await request('/api/dashboard', 'GET', undefined, bobCookie)).status, 200);
  assert.equal((await request(`/api/users/${aliceId}`, 'PUT', { disabled: false })).status, 200);
  assert.equal((await request('/api/dashboard', 'GET', undefined, aliceCookie)).status, 401);
  aliceCookie = await login('alice', resetPassword);
});

test('a user password change verifies the current password, rotates the current cookie and invalidates other sessions', async () => {
  const otherCookie = await login('bob', memberPassword);
  const incorrectPassword = await request('/api/account/password', 'PUT', { currentPassword: 'wrong', newPassword: 'new-personal-password' }, bobCookie);
  assert.equal(incorrectPassword.status, 400);
  assert.deepEqual(await incorrectPassword.json(), { error: '当前密码不正确' });
  assert.equal((await request('/api/dashboard', 'GET', undefined, bobCookie)).status, 200);
  const previousCookie = bobCookie;
  const changed = await request('/api/account/password', 'PUT', { currentPassword: memberPassword, newPassword: 'new-personal-password' }, bobCookie);
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), { authenticated: true, user: { id: bobId, username: 'bob', role: 'member' } });
  bobCookie = cookieFrom(changed as unknown as Response);
  assert.notEqual(bobCookie, previousCookie);
  assert.equal((await request('/api/dashboard', 'GET', undefined, bobCookie)).status, 200);
  assert.equal((await request('/api/dashboard', 'GET', undefined, previousCookie)).status, 401);
  assert.equal((await request('/api/dashboard', 'GET', undefined, otherCookie)).status, 401);
  assert.equal((await request('/api/session', 'POST', { username: 'bob', password: memberPassword }, '')).status, 401);
  assert.equal((await request('/api/session', 'POST', { username: 'bob', password: 'new-personal-password' }, '')).status, 200);
});

test('the site limit counts only the current account and cannot be bypassed by an owner field', async () => {
  const database = await runtime.getD1Database('DB');
  const current = await database.prepare('SELECT COUNT(*) AS count FROM sites WHERE owner_id = ?').bind(aliceId).first<{ count: number }>();
  assert.equal(current?.count, 10);
  await database.batch(Array.from({ length: 50 - current!.count }, (_, index) => database.prepare("INSERT INTO sites(id, owner_id, name, url, mode, adapter, created_at) VALUES (?, ?, 'limit', 'https://limit.example.com', 'bookmark', 'none', ?)")
    .bind(`alice-limit-${index}`, aliceId, new Date().toISOString())));
  const body = { name: '超过限制', url: 'https://limit.example.com', mode: 'bookmark' };
  assert.equal((await request('/api/sites', 'POST', body, aliceCookie)).status, 400);
  assert.equal((await request('/api/sites', 'POST', body, bobCookie)).status, 201);
  assert.equal((await request('/api/sites', 'POST', { ...body, owner_id: 'owner' }, bobCookie)).status, 400);
});

test('the owner can replace a legacy password over 128 characters and previous owner sessions stop working', async () => {
  assert.ok(administratorPassword.length > 128);
  assert.equal((await request('/api/account/password', 'PUT', { currentPassword: administratorPassword, newPassword: 'x'.repeat(129) })).status, 400);
  const changed = await request('/api/account/password', 'PUT', { currentPassword: administratorPassword, newPassword: 'updated-owner-password' });
  assert.equal(changed.status, 200);
  const oldCookie = administratorCookie;
  administratorCookie = cookieFrom(changed as unknown as Response);
  assert.equal((await request('/api/dashboard', 'GET', undefined, oldCookie)).status, 401);
  assert.equal((await request('/api/dashboard')).status, 200);
  assert.equal((await request('/api/session', 'POST', { password: administratorPassword }, '')).status, 401);
  assert.equal((await request('/api/session', 'POST', { password: 'updated-owner-password' }, '')).status, 200);
});
