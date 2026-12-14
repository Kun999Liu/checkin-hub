import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decryptCredential, encryptCredential, createSession, verifySession } from '../src/worker/security.ts';
import { resolveSite, localDay, localHour } from '../src/worker/sites.ts';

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
