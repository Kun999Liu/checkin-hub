import assert from 'node:assert/strict';
import { test } from 'node:test';
import { executeAdapter } from '../src/worker/adapters.ts';
import type { Credential, Requester, SiteRow } from '../src/worker/types.ts';

const token: Credential = { kind: 'bearer', value: 'private-access-token' };
const account: Credential = { kind: 'password', value: '', username: 'account', password: 'private-password' };

function site(url = 'https://xingchiapi.com'): SiteRow {
  const agentRouter = url === 'https://agentrouter.org';
  return {
    id: 'site-id', name: 'Test site', url,
    mode: agentRouter ? 'login' : 'checkin',
    adapter: agentRouter ? 'agentrouter' : 'sub2api',
    enabled: 1, auto_enabled: 1, credential: null, credential_kind: null,
    has_refresh_token: 0, user_id: null, created_at: '2026-12-14T00:00:00Z',
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function mockRequests(responses: Array<Response | Error>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const request: Requester = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    const response = responses.shift();
    assert.ok(response, `Unexpected request to ${String(input)}`);
    if (response instanceof Error) throw response;
    return response;
  };
  return { request, calls };
}

function envelope(data: unknown) {
  return { code: 0, data };
}

test('Xingchi uses its console origin and confirms the returned claimed status', async () => {
  const mock = mockRequests([
    json(envelope({ enabled: true, claimed_today: false, amount: 300, total_count: 4, total_amount: 1200 })),
    json(envelope({ amount: 300, status: { enabled: true, claimed_today: true, total_count: 5 } })),
  ]);
  const result = await executeAdapter({ ...site(), url: 'https://xingchiapi.com/dashboard?from=test' }, token, mock.request);
  assert.equal(result.status, 'success');
  assert.equal(result.message, '签到成功，奖励 300');
  assert.deepEqual(mock.calls.map(({ url, init }) => [url, init.method]), [
    ['https://xingchiapi.com/api/v1/user/checkin', 'GET'],
    ['https://xingchiapi.com/api/v1/user/checkin', 'POST'],
  ]);
  for (const { init } of mock.calls) {
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${token.value}`);
    assert.equal(init.body, undefined);
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test('OmniAI uses the standalone calendar API and its claimed amount', async () => {
  const mock = mockRequests([
    json(envelope({ enabled: true, checked_in: false, can_checkin: true, amount: 60, month: '2026-12' })),
    json(envelope({ amount: 60 })),
  ]);
  const result = await executeAdapter(site('https://sub.omniai.cc'), token, mock.request);
  assert.equal(result.status, 'success');
  assert.match(result.message, /60/);
  assert.deepEqual(mock.calls.map(({ url, init }) => [url, init.method]), [
    ['https://sub.omniai.cc/api/checkin/status', 'GET'],
    ['https://sub.omniai.cc/api/checkin', 'POST'],
  ]);
  assert.equal(mock.calls[1].init.body, undefined);
});

test('APIKey.Casa checks the redeem endpoint and uses checked_in confirmation', async () => {
  const mock = mockRequests([
    json(envelope({ checked_in: false, reward: 25 })),
    json(envelope({ checked_in: true, reward: 25 })),
  ]);
  const result = await executeAdapter(site('https://apikey.casa'), token, mock.request);
  assert.equal(result.status, 'success');
  assert.deepEqual(mock.calls.map(({ url }) => url), [
    'https://apikey.casa/api/v1/redeem/checkin',
    'https://apikey.casa/api/v1/redeem/checkin',
  ]);
  assert.match(result.message, /25/);
});

test('already-claimed status stops before POST for each confirmed protocol', async () => {
  for (const [origin, data] of [
    ['https://xingchiapi.com', { claimed_today: true }],
    ['https://sub.omniai.cc', { checked_in: true }],
    ['https://apikey.casa', { checked_in: true }],
  ] as const) {
    const mock = mockRequests([json(envelope(data))]);
    assert.equal((await executeAdapter(site(origin), token, mock.request)).status, 'already');
    assert.equal(mock.calls.length, 1);
  }
});

test('OmniAI handles structured conflict responses and Xingchi handles its duplicate reason', async () => {
  const omni = mockRequests([
    json(envelope({ checked_in: false, can_checkin: true })),
    json({ code: 409, message: '今天已签到' }, 409),
  ]);
  assert.equal((await executeAdapter(site('https://sub.omniai.cc'), token, omni.request)).status, 'already');

  const xingchi = mockRequests([
    json(envelope({ claimed_today: false })),
    json({ code: 'CONFLICT', reason: 'CHECKIN_ALREADY_CLAIMED' }, 409),
  ]);
  assert.equal((await executeAdapter(site(), token, xingchi.request)).status, 'already');
});

test('disabled check-in and malformed status stop without claiming', async () => {
  for (const data of [{ checked_in: false, enabled: false }, { checked_in: false, can_checkin: false }, {}]) {
    const mock = mockRequests([json(envelope(data))]);
    const result = await executeAdapter(site('https://sub.omniai.cc'), token, mock.request);
    assert.ok(result.status === 'needs_action' || result.status === 'failed');
    assert.equal(mock.calls.length, 1);
  }
});

test('structured HTTP 200 errors never count as a successful claim or expose upstream text', async () => {
  const secret = 'upstream-private-token';
  const mock = mockRequests([
    json(envelope({ checked_in: false })),
    json({ code: 1, message: secret, data: { checked_in: true } }),
  ]);
  const result = await executeAdapter(site('https://apikey.casa'), token, mock.request);
  assert.equal(result.status, 'failed');
  assert.ok(!result.message.includes(secret));
});

test('false or missing claim confirmations do not become success', async () => {
  for (const [origin, status, claim] of [
    ['https://xingchiapi.com', { claimed_today: false }, { status: { claimed_today: false }, amount: 300 }],
    ['https://apikey.casa', { checked_in: false }, { checked_in: false, reward: 25 }],
    ['https://sub.omniai.cc', { checked_in: false }, { checked_in: false, amount: 60 }],
    ['https://sub.omniai.cc', { checked_in: false }, {}],
  ] as const) {
    const mock = mockRequests([json(envelope(status)), json(envelope(claim))]);
    assert.equal((await executeAdapter(site(origin), token, mock.request)).status, 'failed');
  }
});

test('HTML, captcha responses and non-JSON output require action or fail without leaking content', async () => {
  for (const response of [
    new Response('<html>Cloudflare private-access-token</html>', { status: 403, headers: { 'content-type': 'text/html' } }),
    json({ code: 'CAPTCHA_REQUIRED', message: 'private-access-token' }),
    json({ code: 'ERROR', message: '请完成人机验证 private-access-token' }),
    new Response('private-access-token', { status: 200 }),
  ]) {
    const mock = mockRequests([response]);
    const result = await executeAdapter(site(), token, mock.request);
    assert.ok(result.status === 'needs_action' || result.status === 'failed');
    assert.ok(!result.message.includes(token.value));
    assert.equal(mock.calls.length, 1);
  }
});

test('401 refresh rotates both tokens and retries the original endpoint once', async () => {
  const original: Credential = { ...token, refreshToken: 'old-refresh', userId: '42' };
  const mock = mockRequests([
    json({ code: 'UNAUTHORIZED' }, 401),
    json(envelope({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 })),
    json(envelope({ checked_in: false })),
    json(envelope({ amount: 60 })),
  ]);
  const result = await executeAdapter(site('https://sub.omniai.cc'), original, mock.request);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.credential, { ...original, value: 'new-access', refreshToken: 'new-refresh' });
  assert.equal(mock.calls[1].url, 'https://sub.omniai.cc/api/v1/auth/refresh');
  assert.equal(mock.calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(String(mock.calls[1].init.body)), { refresh_token: 'old-refresh' });
  assert.equal(new Headers(mock.calls[2].init.headers).get('authorization'), 'Bearer new-access');
  assert.equal(new Headers(mock.calls[3].init.headers).get('authorization'), 'Bearer new-access');
  assert.equal(original.value, 'private-access-token');
});

test('rotated credentials survive downstream failure and refresh occurs at most once', async () => {
  const original: Credential = { ...token, refreshToken: 'old-refresh' };
  const mock = mockRequests([
    json({ code: 'UNAUTHORIZED' }, 401),
    json(envelope({ access_token: 'new-access', refresh_token: 'new-refresh' })),
    json(envelope({ claimed_today: false })),
    json({ code: 'UNAUTHORIZED' }, 401),
  ]);
  const result = await executeAdapter(site(), original, mock.request);
  assert.equal(result.status, 'needs_auth');
  assert.equal(result.credential?.value, 'new-access');
  assert.equal(result.credential?.refreshToken, 'new-refresh');
  assert.equal(mock.calls.length, 4);
});

test('a claim 401 can refresh and retry POST without a request body', async () => {
  const mock = mockRequests([
    json(envelope({ checked_in: false, reward: 25 })),
    json({ code: 'UNAUTHORIZED' }, 401),
    json(envelope({ access_token: 'new-access', refresh_token: 'new-refresh' })),
    json(envelope({ checked_in: true, reward: 25 })),
  ]);
  const result = await executeAdapter(site('https://apikey.casa'), { ...token, refreshToken: 'old-refresh' }, mock.request);
  assert.equal(result.status, 'success');
  assert.equal(mock.calls[2].url, 'https://apikey.casa/api/v1/auth/refresh');
  assert.equal(mock.calls[3].init.method, 'POST');
  assert.equal(mock.calls[3].init.body, undefined);
});

test('expired credentials without a valid refresh do not claim', async () => {
  const noRefresh = mockRequests([json({ code: 'UNAUTHORIZED' }, 401)]);
  assert.equal((await executeAdapter(site(), token, noRefresh.request)).status, 'needs_auth');
  assert.equal(noRefresh.calls.length, 1);

  const badRefresh = mockRequests([json({ code: 'UNAUTHORIZED' }, 401), json({ code: 'INVALID_REFRESH' }, 401)]);
  const result = await executeAdapter(site(), { ...token, refreshToken: 'expired-refresh' }, badRefresh.request);
  assert.equal(result.status, 'needs_auth');
  assert.equal(result.credential?.value, token.value);
  assert.equal(badRefresh.calls.length, 2);
});

test('AgentRouter Cookie-only configuration requires re-login without calling self', async () => {
  const mock = mockRequests([]);
  const result = await executeAdapter(site('https://agentrouter.org'), { kind: 'cookie', value: 'session=private' }, mock.request);
  assert.equal(result.status, 'needs_action');
  assert.match(result.message, /重新登录/);
  assert.equal(mock.calls.length, 0);
});

test('AgentRouter requires checked_in true in a successful login response', async () => {
  const mock = mockRequests([json({ success: true, data: { id: 42, checked_in: true } })]);
  const result = await executeAdapter(site('https://agentrouter.org'), account, mock.request);
  assert.equal(result.status, 'success');
  assert.equal(mock.calls[0].url, 'https://agentrouter.org/api/user/login?turnstile=');
  assert.equal(mock.calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(String(mock.calls[0].init.body)), { username: 'account', password: account.password });
  assert.equal(mock.calls[0].init.redirect, 'error');
  assert.ok(mock.calls[0].init.signal instanceof AbortSignal);
  assert.deepEqual(result.credential, account);
});

test('AgentRouter login without confirmed reward remains needs_action', async () => {
  for (const data of [{ id: 42, checked_in: false }, { id: 42 }]) {
    const mock = mockRequests([json({ success: true, data })]);
    const result = await executeAdapter(site('https://agentrouter.org'), account, mock.request);
    assert.equal(result.status, 'needs_action');
  }
});

test('AgentRouter failure and verification responses cannot report login success', async () => {
  for (const [response, status] of [
    [json({ success: false, message: 'private-password', data: { checked_in: true } }), 'failed'],
    [json({ success: false, message: 'Turnstile token expired' }), 'needs_action'],
    [json({ success: false }, 401), 'needs_auth'],
    [new Response('<html>private-password</html>', { status: 200, headers: { 'content-type': 'text/html' } }), 'needs_action'],
  ] as const) {
    const mock = mockRequests([response]);
    const result = await executeAdapter(site('https://agentrouter.org'), account, mock.request);
    assert.equal(result.status, status);
    assert.ok(!result.message.includes('private-password'));
  }
});

test('disallowed origins, credentials in URLs, mismatched modes and forged adapters make no requests', async () => {
  for (const invalid of [
    { ...site(), url: 'https://xingchiapi.com.evil.test' },
    { ...site(), url: 'https://xingchiapi.com:8443' },
    { ...site(), url: 'https://user:password@xingchiapi.com' },
    { ...site(), url: 'http://xingchiapi.com' },
    { ...site(), url: 'https://agentrouter.org' },
    { ...site(), adapter: 'agentrouter' as const },
    { ...site(), mode: 'bookmark' as const },
  ]) {
    const mock = mockRequests([]);
    assert.equal((await executeAdapter(invalid, token, mock.request)).status, 'needs_action');
    assert.equal(mock.calls.length, 0);
  }
});

test('network and redirect failures become sanitized results', async () => {
  const mock = mockRequests([new Error('redirect to https://evil.test/private-access-token')]);
  const result = await executeAdapter(site(), token, mock.request);
  assert.equal(result.status, 'failed');
  assert.ok(!result.message.includes('evil'));
  assert.ok(!result.message.includes(token.value));
});

test('every upstream call receives a twelve-second abort deadline', async (context) => {
  const timeouts: number[] = [];
  context.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
    timeouts.push(milliseconds);
    return new AbortController().signal;
  });
  const mock = mockRequests([
    json({ code: 'UNAUTHORIZED' }, 401),
    json(envelope({ access_token: 'new-access', refresh_token: 'new-refresh' })),
    json(envelope({ claimed_today: false })),
    json(envelope({ status: { claimed_today: true }, amount: 300 })),
  ]);
  assert.equal((await executeAdapter(site(), { ...token, refreshToken: 'refresh' }, mock.request)).status, 'success');
  assert.deepEqual(timeouts, [12_000, 12_000, 12_000, 12_000]);
});

test('non-JSON conflicts and unknown conflict codes cannot claim a completed check-in', async () => {
  for (const response of [
    new Response('<html>challenge</html>', { status: 409, headers: { 'content-type': 'text/html' } }),
    json({ code: 'UNKNOWN_CONFLICT', message: 'private-token' }, 409),
  ]) {
    const mock = mockRequests([json(envelope({ checked_in: false })), response]);
    const result = await executeAdapter(site('https://sub.omniai.cc'), token, mock.request);
    assert.ok(result.status === 'needs_action' || result.status === 'failed');
  }
});
