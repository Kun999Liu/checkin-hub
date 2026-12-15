import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decryptCredential, encryptCredential, createSession, verifySession, hashPassword, verifyPassword, createUserSession, verifyUserSession } from '../src/worker/security.ts';
import { resolveSite, localDay, localHour } from '../src/worker/sites.ts';
import { checkinConfigSchema, resolveCheckinPath, validatePublicSiteUrl } from '../src/shared/checkin.ts';
import { getTokenExpiry } from '../src/shared/token.ts';

const encryptionKey = Buffer.alloc(32, 7).toString('base64');

test('credentials are encrypted with random IV and authenticated site binding', async () => {
  const value = { kind: 'bearer' as const, value: 'private-token' };
  const encrypted = await encryptCredential(value, 'xingchi', encryptionKey);
  assert.ok(!encrypted.includes('private-token'));
  assert.notEqual(encrypted, await encryptCredential(value, 'xingchi', encryptionKey));
  assert.deepEqual(await decryptCredential(encrypted, 'xingchi', encryptionKey), value);
  await assert.rejects(decryptCredential(encrypted, 'omniai', encryptionKey));
  await assert.rejects(decryptCredential(encrypted, 'xingchi', Buffer.alloc(32, 8).toString('base64')));
});

test('signed sessions reject forgery and expired sessions', async () => {
  const secret = 'a'.repeat(40);
  const session = await createSession(secret, 1000);
  assert.equal(await verifySession(session, secret, 1001), true);
  assert.equal(await verifySession(session + 'x', secret, 1001), false);
  assert.equal(await verifySession(session, 'b'.repeat(40), 1001), false);
  assert.equal(await verifySession(session, secret, 1000 + 7 * 86400 + 1), false);
});

test('user passwords use salted PBKDF2 and reject incorrect or malformed hashes', async () => {
  const password = 'test-private-password';
  const hash = await hashPassword(password);
  assert.match(hash, /^pbkdf2-sha256\$100000\$/);
  assert.ok(!hash.includes(password));
  assert.notEqual(hash, await hashPassword(password));
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword('incorrect-password', hash), false);
  for (const malformed of ['', 'plain-password', hash + '$extra', hash.replace('100000', '1')]) {
    assert.equal(await verifyPassword(password, malformed), false);
  }
});

test('identity sessions sign the account and revocation version and reject legacy cookies', async () => {
  const secret = 's'.repeat(40);
  const token = await createUserSession(secret, { id: 'member-id', session_version: 3 }, 1000);
  assert.deepEqual(await verifyUserSession(token, secret, 1001), { userId: 'member-id', sessionVersion: 3 });
  assert.equal(await verifyUserSession(token + 'x', secret, 1001), null);
  assert.equal(await verifyUserSession(token, 'other-secret', 1001), null);
  assert.equal(await verifyUserSession(token, secret, 1000 + 7 * 86400 + 1), null);
  assert.equal(await verifyUserSession(await createSession(secret, 1000), secret, 1001), null);
  assert.equal(await verifySession(token, secret, 1001), false);
});

test('adapters only send credentials to exact registered HTTPS origins', () => {
  assert.equal(resolveSite('https://xingchiapi.com/path', 'checkin').adapter, 'sub2api');
  assert.equal(resolveSite('https://agentrouter.org', 'login').adapter, 'agentrouter');
  assert.throws(() => resolveSite('https://xingchiapi.com.evil.com', 'checkin'));
  assert.throws(() => resolveSite('https://xingchiapi.com:8443', 'checkin'));
  assert.throws(() => resolveSite('http://xingchiapi.com', 'checkin'));
  assert.throws(() => resolveSite('https://user:pass@xingchiapi.com', 'checkin'));
  assert.throws(() => resolveSite('javascript:alert(1)', 'bookmark'));
  assert.equal(resolveSite('https://example.com', 'bookmark').adapter, 'none');
  assert.throws(() => resolveSite('https://agentrouter.org', 'checkin'));
});

test('checkin dates switch at midnight in Shanghai', () => {
  assert.equal(localDay(new Date('2026-12-14T15:59:59Z')), '2026-12-14');
  assert.equal(localDay(new Date('2026-12-14T16:00:00Z')), '2026-12-15');
  assert.equal(localHour(new Date('2026-12-14T01:00:00Z')), 9);
});

test('custom authorization destinations require public HTTPS domain names', () => {
  assert.equal(validatePublicSiteUrl('https://api.example.com/console').origin, 'https://api.example.com');
  for (const value of ['http://example.com', 'https://127.0.0.1', 'https://2130706433', 'https://[::1]',
    'https://10.0.0.1', 'https://metadata.google.internal', 'https://localhost', 'https://a.local',
    'https://a.home.arpa', 'https://example.com:8443', 'https://user:pass@example.com']) {
    assert.throws(() => validatePublicSiteUrl(value));
  }
  assert.equal(resolveCheckinPath('https://example.com', '/api/checkin?day=today'), 'https://example.com/api/checkin?day=today');
  for (const path of ['//evil.com/api', 'https://evil.com/api', '/\\evil.com/api', '/api#fragment', '/api\n']) {
    assert.throws(() => resolveCheckinPath('https://example.com', path));
  }
});

test('custom checkin configuration requires a valid JSON request and explicit success condition', () => {
  const valid = { protocol: 'custom', path: '/api/checkin', method: 'POST', successPath: 'data.claimed', successValue: true };
  assert.equal(checkinConfigSchema.safeParse(valid).success, true);
  assert.equal(checkinConfigSchema.safeParse({ ...valid, successValue: null }).success, true);
  for (const patch of [
    { body: '{bad' }, { method: 'GET', body: '{}' }, { successPath: 'constructor.success' },
    { path: '//evil.com/api' }, { successPath: '' }, { successValue: undefined }, { method: 'PUT' },
  ]) assert.equal(checkinConfigSchema.safeParse({ ...valid, ...patch }).success, false);
  assert.equal(checkinConfigSchema.safeParse({ protocol: 'newapi', path: '/api/custom' }).success, false);
});

test('credential expiry metadata reads only finite JWT expiration values', () => {
  const token = (payload: unknown) => `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
  assert.equal(getTokenExpiry(token({ exp: 1797314400, other: 'private' })), '2026-12-15T06:00:00.000Z');
  for (const value of ['opaque-token', token({}), token({ exp: '1797314400' }), token({ exp: -1 }), token({ exp: 1e99 })]) {
    assert.equal(getTokenExpiry(value), null);
  }
});
