import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCheckinSession, executeAdapter, queryBalance } from '../src/worker/adapters.ts';
import type { Credential, Requester, SiteRow } from '../src/worker/types.ts';
import type { CheckinConfig } from '../src/shared/checkin.ts';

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

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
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

function configuredSite(config: CheckinConfig, url = 'https://example.com'): SiteRow {
  return { ...site(), url, adapter: config.protocol === 'agentrouter' ? 'agentrouter' : 'http',
    mode: config.protocol === 'agentrouter' ? 'login' : 'checkin', checkin_config: JSON.stringify(config) };
}

test('a single check-in reuses its refreshed Sub2API password session between both balances and the claim', async () => {
  const target = configuredSite({ protocol: 'sub2api' });
  const mock = mockRequests([
    json(envelope({ access_token: 'first', refresh_token: 'refresh' })),
    json({}, 401),
    json(envelope({ access_token: 'rotated', refresh_token: 'next-refresh' })),
    json(envelope({ balance: 10 })),
    json(envelope({ claimed_today: false })),
    json(envelope({ status: { claimed_today: true }, amount: 5 })),
    json(envelope({ balance: 15 })),
  ]);
  const { queryBalance, executeAdapter } = createCheckinSession(mock.request);
  const before = await queryBalance(target, account);
  const claim = await executeAdapter({ ...target }, { ...account });
  const after = await queryBalance({ ...target }, { ...account });
  assert.deepEqual([before.value, claim.status, after.value], [10, 'success', 15]);
  for (const result of [before, claim, after]) assert.deepEqual(result.credential, account);
  assert.deepEqual(mock.calls.map(({ url }) => new URL(url).pathname), [
    '/api/v1/auth/login', '/api/v1/auth/me', '/api/v1/auth/refresh', '/api/v1/auth/me',
    '/api/v1/user/checkin', '/api/v1/user/checkin', '/api/v1/auth/me',
  ]);
  assert.ok(mock.calls.slice(3).every(({ init }) => new Headers(init.headers).get('authorization') === 'Bearer rotated'));
});

test('a New API session reuses its cookie and user ID after a failed balance endpoint', async () => {
  const target = configuredSite({ protocol: 'newapi' });
  const mock = mockRequests([
    json({ success: true, data: { id: 21 } }, 200, { 'set-cookie': 'session=temporary; Path=/; HttpOnly' }),
    json({}, 403),
    json({ success: true }),
    json({ success: true, data: { quota: 30 } }),
    json({ success: true, data: { quota_per_unit: 10, display_in_currency: true } }),
  ]);
  const session = createCheckinSession(mock.request);
  const before = await session.queryBalance(target, account);
  const claim = await session.executeAdapter(target, account);
  const after = await session.queryBalance(target, account);
  assert.deepEqual([before.status, claim.status, after.value], ['needs_action', 'success', 3]);
  for (const result of [before, claim, after]) assert.deepEqual(result.credential, account);
  assert.deepEqual(mock.calls.map(({ url }) => new URL(url).pathname), [
    '/api/user/login', '/api/user/self', '/api/user/checkin', '/api/user/self', '/api/status',
  ]);
  for (const { init } of mock.calls.slice(1, 4)) {
    assert.equal(new Headers(init.headers).get('cookie'), 'session=temporary');
    assert.equal(new Headers(init.headers).get('new-api-user'), '21');
  }
});

test('password login failures are not retried by the claim and do not persist across runs', async () => {
  const target = configuredSite({ protocol: 'jarvis' });
  for (const [login, expected] of [
    [json({ reason: 'TURNSTILE_VERIFICATION_FAILED' }, 400), 'needs_action'],
    [json({}, 401), 'needs_auth'],
    [new Error('offline'), 'failed'],
  ] as const) {
    const mock = mockRequests([login, json(envelope({ access_token: 'fresh' })), json({ checkin: { done: true } })]);
    const session = createCheckinSession(mock.request);
    const balance = await session.queryBalance(target, account);
    const claim = await session.executeAdapter(target, account);
    assert.equal(balance.status, expected);
    assert.equal(claim.status, expected);
    assert.equal(claim.message, balance.message);
    assert.equal(mock.calls.length, 1);
    assert.equal((await createCheckinSession(mock.request).executeAdapter(target, account)).status, 'already');
    assert.equal(mock.calls.length, 3);
  }
});

test('a change of site, owner, protocol or credential discards the previous password session', async () => {
  const original = { ...configuredSite({ protocol: 'sub2api' }), owner_id: 'first', credential: 'encrypted' };
  for (const [sitePatch, accountPatch] of [
    [{ id: 'another' }, {}],
    [{ owner_id: 'another' }, {}],
    [{ url: 'https://another.example.com' }, {}],
    [{ checkin_config: JSON.stringify({ protocol: 'jarvis' }) }, {}],
    [{ mode: 'account' }, {}],
    [{ credential: 'replaced' }, {}],
    [{ user_id: '123' }, {}],
    [{}, { username: 'another' }],
    [{}, { password: 'changed' }],
  ] as const) {
    const mock = mockRequests([json(envelope({ access_token: 'old' })), json(envelope({ balance: 1 })), json({}, 401)]);
    const session = createCheckinSession(mock.request);
    assert.equal((await session.queryBalance(original, account)).value, 1);
    assert.equal((await session.queryBalance({ ...original, ...sitePatch }, { ...account, ...accountPatch })).status, 'needs_auth');
    assert.equal(mock.calls.length, 3);
    assert.equal(new URL(mock.calls[2].url).pathname, '/api/v1/auth/login');
    assert.equal(new Headers(mock.calls[2].init.headers).has('authorization'), false);
  }
});

test('explicit Bearer, Cookie and AgentRouter rewards do not consume cached password sessions', async () => {
  const target = configuredSite({ protocol: 'newapi' });
  const mock = mockRequests([
    json({ success: true, data: { access_token: 'temporary', id: 42 } }),
    json({}, 403),
    json({ success: true }),
    json({ success: true }),
    json({ success: true, data: { checked_in: false } }),
    json({ success: true, data: { checked_in: true } }),
  ]);
  const session = createCheckinSession(mock.request);
  await session.queryBalance(target, account);
  assert.equal((await session.executeAdapter(target, token)).status, 'success');
  assert.equal((await session.executeAdapter(target, { kind: 'cookie', value: 'session=explicit' })).status, 'success');
  assert.equal(new Headers(mock.calls[2].init.headers).get('authorization'), 'Bearer ' + token.value);
  assert.equal(new Headers(mock.calls[3].init.headers).get('cookie'), 'session=explicit');
  const reward = site('https://agentrouter.org');
  assert.equal((await session.executeAdapter(reward, account)).status, 'needs_action');
  assert.equal((await session.executeAdapter(reward, account)).status, 'success');
  assert.equal(mock.calls.filter(({ url }) => url === reward.url + '/api/user/login?turnstile=').length, 2);
});

test('Jarvis existing Sub2API selections use the separate perks service and confirm the claimed status', async () => {
  const target = configuredSite({ protocol: 'sub2api' }, 'https://jarvisai.to');
  const mock = mockRequests([
    json({ user: { banned: false }, checkin: { done: false } }),
    json({ amount: 340, streak: 3 }),
    json({ user: { banned: false }, checkin: { done: true } }),
  ]);
  const result = await executeAdapter(target, token, mock.request);
  assert.equal(result.status, 'success');
  assert.match(result.message, /340/);
  assert.deepEqual(mock.calls.map(({ url, init }) => [url, init.method]), [
    ['https://jarvisai.to/perks/api/status', 'GET'],
    ['https://jarvisai.to/perks/api/checkin', 'POST'],
    ['https://jarvisai.to/perks/api/status', 'GET'],
  ]);
  assert.ok(mock.calls.every(({ init }) => init.body === undefined && init.redirect === 'error'));
});

test('Jarvis handles already claimed, banned, capped-zero rewards and strict post-claim confirmation', async () => {
  const target = configuredSite({ protocol: 'jarvis' }, 'https://jarvisai.to');
  for (const [state, status] of [
    [{ user: { banned: false }, checkin: { done: true } }, 'already'],
    [{ user: { banned: true }, checkin: { done: false } }, 'needs_action'],
    [{ user: {}, checkin: {} }, 'failed'],
  ] as const) {
    const mock = mockRequests([json(state)]);
    assert.equal((await executeAdapter(target, token, mock.request)).status, status);
    assert.equal(mock.calls.length, 1);
  }
  for (const [finalState, status] of [
    [{ checkin: { done: true } }, 'success'],
    [{ checkin: { done: false } }, 'failed'],
    [{ checkin: { done: 'true' } }, 'failed'],
  ] as const) {
    const mock = mockRequests([json({ checkin: { done: false } }), json({ capped: true, amount: 0 }), json(finalState)]);
    const result = await executeAdapter(target, token, mock.request);
    assert.equal(result.status, status);
    if (status === 'success') assert.match(result.message, /封顶/);
  }
});

test('Jarvis refreshes expired login once and verifies conflicts with the status endpoint', async () => {
  const mock = mockRequests([
    json({ error: 'expired' }, 401),
    json(envelope({ access_token: 'rotated', refresh_token: 'rotated-refresh' })),
    json({ checkin: { done: false } }),
    json({ error: 'already' }, 409),
    json({ checkin: { done: true } }),
  ]);
  const result = await executeAdapter(configuredSite({ protocol: 'jarvis' }, 'https://jarvisai.to'), { ...token, refreshToken: 'refresh' }, mock.request);
  assert.equal(result.status, 'already');
  assert.equal(result.credential?.value, 'rotated');
  assert.equal(mock.calls.filter(({ url }) => url.endsWith('/auth/refresh')).length, 1);
});

test('Sub2API password login performs check-in and keeps the original password credential', async () => {
  const target = configuredSite({ protocol: 'sub2api' }, 'https://keyruo.com');
  const mock = mockRequests([
    json(envelope({ access_token: 'fresh-access', refresh_token: 'fresh-refresh', expires_in: 3600, user: { id: 7 } })),
    json(envelope({ claimed_today: false, enabled: true, amount: 100 })),
    json(envelope({ status: { claimed_today: true }, amount: 100 })),
  ]);
  const result = await executeAdapter(target, account, mock.request);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.credential, account);
  assert.deepEqual(mock.calls.map(({ url, init }) => [url, init.method]), [
    ['https://keyruo.com/api/v1/auth/login', 'POST'],
    ['https://keyruo.com/api/v1/user/checkin', 'GET'],
    ['https://keyruo.com/api/v1/user/checkin', 'POST'],
  ]);
  assert.deepEqual(JSON.parse(String(mock.calls[0].init.body)), { email: account.username, password: account.password });
  assert.equal(new Headers(mock.calls[0].init.headers).get('x-user-ui-request'), '1');
  assert.equal(new Headers(mock.calls[0].init.headers).get('content-type'), 'application/json');
  for (const call of mock.calls.slice(1)) {
    assert.equal(new Headers(call.init.headers).get('authorization'), 'Bearer fresh-access');
    assert.equal(new Headers(call.init.headers).get('x-user-ui-request'), '1');
    assert.equal(new Headers(call.init.headers).get('cookie'), null);
  }
  assert.ok(mock.calls.every(({ init }) => init.redirect === 'error'));
});

test('Sub2API password login refreshes balances for Sub2API and Jarvis without replacing the password', async () => {
  for (const [url, protocol] of [['https://openminds.one', 'sub2api'], ['https://keyruo.com', 'sub2api'], ['https://jarvisai.to', 'jarvis']] as const) {
    const mock = mockRequests([
      json(envelope({ access_token: 'balance-access', refresh_token: 'balance-refresh' })),
      json(envelope({ balance: 405.38 })),
    ]);
    const result = await queryBalance(configuredSite({ protocol }, `${url}/dashboard`), account, mock.request);
    assert.equal(result.status, 'success');
    assert.equal(result.value, 405.38);
    assert.equal(result.currency, 'USD');
    assert.deepEqual(result.credential, account);
    assert.deepEqual(mock.calls.map(({ url: callUrl, init }) => [callUrl, init.method]), [
      [`${url}/api/v1/auth/login`, 'POST'],
      [`${url}/api/v1/auth/me`, 'GET'],
    ]);
    assert.equal(new Headers(mock.calls[1].init.headers).get('authorization'), 'Bearer balance-access');
  }
});

test('Sub2API password login maps verification, 2FA and credential failures without protected calls', async () => {
  const target = configuredSite({ protocol: 'sub2api' }, 'https://openminds.one');
  for (const [response, status] of [
    [json({ code: 400, message: 'turnstile verification failed', reason: 'TURNSTILE_VERIFICATION_FAILED' }, 400), 'needs_action'],
    [json(envelope({ requires_2fa: true, temp_token: 'private-temp-token' })), 'needs_action'],
    [json({ code: 401, message: 'invalid email or password', reason: 'INVALID_CREDENTIALS' }, 401), 'needs_auth'],
    [json({ code: 500, message: 'database error' }, 500), 'failed'],
    [json(envelope({ user: { id: 1 } })), 'failed'],
    [new Response('<html>challenge</html>', { status: 403, headers: { 'content-type': 'text/html' } }), 'needs_action'],
  ] as const) {
    const mock = mockRequests([response]);
    const result = await executeAdapter(target, account, mock.request);
    assert.equal(result.status, status);
    assert.equal(mock.calls.length, 1);
    assert.ok(!result.message.includes('private-temp-token'));
  }
  const businessFailure = mockRequests([json({ code: 401, message: 'invalid email or password', reason: 'INVALID_CREDENTIALS' })]);
  assert.equal((await executeAdapter(target, account, businessFailure.request)).status, 'needs_auth');
});

test('Xingchi balance login explains the Turnstile token fallback', async () => {
  const target = { ...site(), mode: 'account' as const };
  const mock = mockRequests([json({ code: 400, message: 'turnstile verification failed', reason: 'TURNSTILE_VERIFICATION_FAILED' }, 400)]);
  const result = await queryBalance(target, account, mock.request);
  assert.equal(result.status, 'needs_action');
  assert.match(result.message, /Turnstile/);
  assert.match(result.message, /Bearer/);
  assert.equal(mock.calls.length, 1);
  const limited = mockRequests([json({}, 429)]);
  const retry = await queryBalance(target, account, limited.request);
  assert.match(retry.message, /过于频繁/);
  assert.doesNotMatch(retry.message, /Turnstile/);
});

test('Sub2API password sessions refresh temporary tokens once without replacing the password', async () => {
  const mock = mockRequests([
    json(envelope({ access_token: 'first-access', refresh_token: 'first-refresh' })),
    json({ code: 'TOKEN_EXPIRED' }, 401),
    json(envelope({ access_token: 'second-access', refresh_token: 'second-refresh' })),
    json(envelope({ claimed_today: false })),
    json(envelope({ status: { claimed_today: true }, amount: 50 })),
  ]);
  const result = await executeAdapter(configuredSite({ protocol: 'sub2api' }, 'https://keyruo.com'), account, mock.request);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.credential, account);
  assert.equal(mock.calls[2].url, 'https://keyruo.com/api/v1/auth/refresh');
  assert.deepEqual(JSON.parse(String(mock.calls[2].init.body)), { refresh_token: 'first-refresh' });
  assert.equal(new Headers(mock.calls[3].init.headers).get('authorization'), 'Bearer second-access');
});

test('Jarvis password login uses the Sub2API session for perks check-in and preserves the password', async () => {
  const target = configuredSite({ protocol: 'jarvis' }, 'https://jarvisai.to');
  const mock = mockRequests([
    json(envelope({ access_token: 'jarvis-access', refresh_token: 'jarvis-refresh', user: { id: 3 } })),
    json({ user: { banned: false }, checkin: { done: false } }),
    json({ amount: 340, streak: 3 }),
    json({ user: { banned: false }, checkin: { done: true } }),
  ]);
  const result = await executeAdapter(target, account, mock.request);
  assert.equal(result.status, 'success');
  assert.match(result.message, /340/);
  assert.deepEqual(result.credential, account);
  assert.deepEqual(mock.calls.map(({ url, init }) => [url, init.method]), [
    ['https://jarvisai.to/api/v1/auth/login', 'POST'],
    ['https://jarvisai.to/perks/api/status', 'GET'],
    ['https://jarvisai.to/perks/api/checkin', 'POST'],
    ['https://jarvisai.to/perks/api/status', 'GET'],
  ]);
  assert.ok(mock.calls.slice(1).every(({ init }) => new Headers(init.headers).get('authorization') === 'Bearer jarvis-access'));
});

test('New API password login uses the returned access token and user ID for balances and check-in', async () => {
  const balanceSite = configuredSite({ protocol: 'newapi' });
  const balance = mockRequests([
    json({ success: true, data: { access_token: 'newapi-access', token_type: 'Bearer', user: { id: 42 } } }),
    json({ success: true, data: { quota: 1250000 } }),
    json({ success: true, data: { quota_per_unit: 500000, display_in_currency: true } }),
  ]);
  const result = await queryBalance(balanceSite, account, balance.request);
  assert.equal(result.status, 'success');
  assert.equal(result.value, 2.5);
  assert.equal(result.currency, 'USD');
  assert.deepEqual(result.credential, account);
  assert.deepEqual(balance.calls.map(({ url, init }) => [url, init.method]), [
    ['https://example.com/api/user/login', 'POST'],
    ['https://example.com/api/user/self', 'GET'],
    ['https://example.com/api/status', 'GET'],
  ]);
  assert.deepEqual(JSON.parse(String(balance.calls[0].init.body)), { username: account.username, password: account.password });
  const headers = new Headers(balance.calls[1].init.headers);
  assert.equal(headers.get('authorization'), 'Bearer newapi-access');
  assert.equal(headers.get('new-api-user'), '42');

  const checkinSite = configuredSite({ protocol: 'newapi' }, 'https://keyruo.com');
  const checkin = mockRequests([
    json({ success: true, data: { access_token: 'checkin-access', user: { id: 9 } } }),
    json({ success: true, message: '签到成功' }),
  ]);
  const checkedIn = await executeAdapter(checkinSite, account, checkin.request);
  assert.equal(checkedIn.status, 'success');
  assert.deepEqual(checkedIn.credential, account);
  assert.equal(checkin.calls[1].url, 'https://keyruo.com/api/user/checkin');
  assert.equal(checkin.calls[1].init.method, 'POST');
  assert.equal(new Headers(checkin.calls[1].init.headers).get('authorization'), 'Bearer checkin-access');
  assert.equal(new Headers(checkin.calls[1].init.headers).get('new-api-user'), '9');
});

test('AgentRouter password login uses the returned session cookie for balance queries', async () => {
  const target: SiteRow = { ...configuredSite({ protocol: 'newapi' }, 'https://agentrouter.org'), mode: 'account' };
  const mock = mockRequests([
    json({ success: true, data: { id: 42, username: 'account', checked_in: true } }, 200, { 'set-cookie': 'session=signed-session-value; Path=/; HttpOnly' }),
    json({ success: true, data: { quota: 202690000 } }),
    json({ success: true, data: { quota_per_unit: 500000, display_in_currency: true } }),
  ]);
  const result = await queryBalance(target, account, mock.request);
  assert.equal(result.status, 'success');
  assert.equal(result.value, 405.38);
  assert.equal(result.currency, 'USD');
  assert.deepEqual(result.credential, account);
  assert.deepEqual(mock.calls.map(({ url, init }) => [url, init.method]), [
    ['https://agentrouter.org/api/user/login?turnstile=', 'POST'],
    ['https://agentrouter.org/api/user/self', 'GET'],
    ['https://agentrouter.org/api/status', 'GET'],
  ]);
  assert.deepEqual(JSON.parse(String(mock.calls[0].init.body)), { username: account.username, password: account.password });
  const headers = new Headers(mock.calls[1].init.headers);
  assert.equal(headers.get('cookie'), 'session=signed-session-value');
  assert.equal(headers.get('new-api-user'), '42');
  assert.equal(headers.get('authorization'), null);
});

test('New API password login classifies bad credentials, verification and missing session responses', async () => {
  const target = configuredSite({ protocol: 'newapi' });
  const wrong = mockRequests([json({ success: false, message: '用户名或密码错误，或用户已被封禁' })]);
  assert.equal((await queryBalance(target, account, wrong.request)).status, 'needs_auth');
  assert.equal(wrong.calls.length, 1);
  const captcha = mockRequests([json({ success: false, message: 'Turnstile token expired' })]);
  assert.equal((await executeAdapter(target, account, captcha.request)).status, 'needs_action');
  const twoFactor = mockRequests([json({ success: true, data: { requires_2fa: true, temp_token: 'private-temp-token' } })]);
  const result = await executeAdapter(target, account, twoFactor.request);
  assert.equal(result.status, 'needs_action');
  assert.ok(!result.message.includes('private-temp-token'));
  const noSession = mockRequests([json({ success: true, data: { id: 7, checked_in: true } })]);
  assert.equal((await executeAdapter(target, account, noSession.request)).status, 'needs_action');
});

test('AgentRouter invalid password responses are classified as needs_auth', async () => {
  const mock = mockRequests([json({ success: false, message: '用户名或密码错误，或用户已被封禁' })]);
  const result = await executeAdapter(site('https://agentrouter.org'), account, mock.request);
  assert.equal(result.status, 'needs_auth');
  assert.ok(!result.message.includes('用户名'));
});

test('missing check-in paths report a protocol mismatch rather than an unrecognized response', async () => {
  for (const status of [404, 405]) {
    const mock = mockRequests([new Response('404 page not found', { status, headers: { 'content-type': 'text/plain' } })]);
    const result = await executeAdapter(site(), token, mock.request);
    assert.equal(result.status, 'needs_action');
    assert.match(result.message, /签到协议/);
    assert.match(result.message, new RegExp(String(status)));
  }
});

test('Sub2API balances read auth/me as USD, keep zero and negative balances and reject missing values', async () => {
  for (const value of [0, 0.000012, 123.45, -0.5]) {
    const mock = mockRequests([json(envelope({ balance: value, frozen_balance: 40 }))]);
    const result = await queryBalance(configuredSite({ protocol: 'sub2api' }), token, mock.request);
    assert.equal(result.status, 'success');
    assert.equal(result.value, value);
    assert.equal(result.currency, 'USD');
    assert.equal(mock.calls[0].url, 'https://example.com/api/v1/auth/me');
    assert.equal(mock.calls[0].init.method, 'GET');
  }
  for (const data of [{}, { balance: null }, { balance: '25' }, { frozen_balance: 100 }]) {
    const mock = mockRequests([json(envelope(data))]);
    const result = await queryBalance(configuredSite({ protocol: 'jarvis' }, 'https://jarvisai.to'), token, mock.request);
    assert.equal(result.status, 'failed');
    assert.equal(result.value, undefined);
  }
});

test('balance refresh rotates credentials once and keeps authentication failures explicit', async () => {
  const mock = mockRequests([
    json({ code: 'TOKEN_EXPIRED' }, 401),
    json(envelope({ access_token: 'balance-rotated', refresh_token: 'balance-refresh' })),
    json(envelope({ balance: 25 })),
  ]);
  const result = await queryBalance(site(), { ...token, refreshToken: 'old-refresh' }, mock.request);
  assert.equal(result.status, 'success');
  assert.equal(result.credential?.value, 'balance-rotated');
  const expired = mockRequests([json({ code: 'TOKEN_EXPIRED' }, 401)]);
  assert.equal((await queryBalance(site(), token, expired.request)).status, 'needs_auth');
});

test('New API balances convert quotas to USD only when public metadata explicitly enables USD display', async () => {
  const target = configuredSite({ protocol: 'newapi' });
  const mock = mockRequests([
    json({ success: true, data: { quota: 211286331 } }),
    json({ success: true, data: { quota_per_unit: 500000, display_in_currency: true, usd_exchange_rate: 7.12 } }),
  ]);
  const result = await queryBalance(target, { kind: 'cookie', value: 'session=balance', userId: '42' }, mock.request);
  assert.deepEqual(result, { status: 'success', message: '可用额度已更新', value: 422.572662, currency: 'USD' });
  const headers = new Headers(mock.calls[0].init.headers);
  assert.equal(headers.get('Cookie'), 'session=balance');
  assert.equal(headers.get('New-Api-User'), '42');
  assert.equal(mock.calls[0].url, 'https://example.com/api/user/self');
  assert.equal(mock.calls[1].url, 'https://example.com/api/status');
  assert.equal(new Headers(mock.calls[1].init.headers).get('Cookie'), null);
  assert.equal(new Headers(mock.calls[1].init.headers).get('Authorization'), null);
  assert.equal(mock.calls[1].init.redirect, 'error');

  for (const metadata of [
    { quota_per_unit: 500000, display_in_currency: false },
    { quota_per_unit: 500000, display_in_currency: true, quota_display_type: 'CNY' },
    { quota_per_unit: 500000, display_in_currency: true, quota_display_type: 'CUSTOM' },
    { quota_per_unit: 500000, display_in_currency: true, currency_code: 'CNY' },
    { currency: { quotaDisplayType: 'CNY', quotaPerUnit: 500000 }, display_in_currency: true },
    { quota_per_unit: 0, display_in_currency: true },
    { quota_per_unit: 500000 },
  ]) {
    const fallback = mockRequests([
      json({ success: true, data: { quota: 1250000 } }),
      json({ success: true, data: metadata }),
    ]);
    const unchanged = await queryBalance(target, token, fallback.request);
    assert.equal(unchanged.value, 1250000);
    assert.equal(unchanged.currency, 'quota');
  }

  const modernUsd = mockRequests([
    json({ success: true, data: { quota: 1250000 } }),
    json({ success: true, data: { currency: { quotaDisplayType: 'USD', quotaPerUnit: 500000 } } }),
  ]);
  const converted = await queryBalance(target, token, modernUsd.request);
  assert.equal(converted.value, 2.5);
  assert.equal(converted.currency, 'USD');

  for (const unavailableMetadata of [new Error('metadata unavailable'), json({ success: false }, 503)]) {
    const fallback = mockRequests([
      json({ success: true, data: { quota: 1250000 } }),
      unavailableMetadata,
    ]);
    const unchanged = await queryBalance(target, token, fallback.request);
    assert.equal(unchanged.value, 1250000);
    assert.equal(unchanged.currency, 'quota');
  }

  const wrong = mockRequests([json({ success: false, data: { quota: 0 } })]);
  assert.equal((await queryBalance(target, token, wrong.request)).status, 'failed');
});

test('newly configured public domains use their selected protocol, not a domain fallback', async () => {
  for (const [protocol, status, claim, expectedPath] of [
    ['sub2api', { claimed_today: false }, { status: { claimed_today: true } }, '/api/v1/user/checkin'],
    ['omniai', { checked_in: false }, { amount: 12 }, '/api/checkin'],
    ['casa', { checked_in: false }, { checked_in: true }, '/api/v1/redeem/checkin'],
  ] as const) {
    const mock = mockRequests([
      json(envelope(status)), json(envelope(claim)),
      ...(protocol === 'omniai' ? [json(envelope({ checked_in: true }))] : []),
    ]);
    const result = await executeAdapter(configuredSite({ protocol }), token, mock.request);
    assert.equal(result.status, 'success');
    assert.equal(mock.calls[1].url, `https://example.com${expectedPath}`);
    assert.ok(mock.calls.every((call) => call.init.redirect === 'error'));
  }
});

test('New API supports Bearer or Cookie with the configured user ID and explicit success', async () => {
  for (const credential of [token, { kind: 'cookie' as const, value: 'session=private' }]) {
    const mock = mockRequests([json({ success: true, message: '签到成功', data: { quota: 100 } })]);
    assert.equal((await executeAdapter(configuredSite({ protocol: 'newapi' }), { ...credential, userId: '123' }, mock.request)).status, 'success');
    assert.equal(mock.calls[0].url, 'https://example.com/api/user/checkin');
    assert.equal(mock.calls[0].init.method, 'POST');
    const headers = new Headers(mock.calls[0].init.headers);
    assert.equal(headers.get('new-api-user'), '123');
    assert.equal(headers.get(credential.kind === 'bearer' ? 'authorization' : 'cookie'), credential.kind === 'bearer' ? `Bearer ${credential.value}` : credential.value);
    assert.equal(headers.get(credential.kind === 'bearer' ? 'cookie' : 'authorization'), null);
  }
  for (const [response, expected] of [
    [{ success: false, message: '今日已签到' }, 'already'],
    [{ success: false, message: '尚未签到' }, 'failed'],
    [{ success: 'true' }, 'failed'],
  ] as const) {
    const mock = mockRequests([json(response)]);
    assert.equal((await executeAdapter(configuredSite({ protocol: 'newapi' }), token, mock.request)).status, expected);
  }
});

test('custom checkins send the configured request and require a strictly matching JSON value', async () => {
  const config: CheckinConfig = { protocol: 'custom', path: '/rewards/claim?daily=1', method: 'POST', body: '{"day":"today"}', successPath: 'data.claimed', successValue: true };
  const mock = mockRequests([json({ data: { claimed: true } })]);
  assert.equal((await executeAdapter(configuredSite(config), token, mock.request)).status, 'success');
  assert.equal(mock.calls[0].url, 'https://example.com/rewards/claim?daily=1');
  assert.equal(mock.calls[0].init.body, config.body);
  assert.equal(new Headers(mock.calls[0].init.headers).get('content-type'), 'application/json');
  for (const body of [{ data: { claimed: 'true' } }, { data: {} }, { success: true }]) {
    const bad = mockRequests([json(body)]);
    assert.equal((await executeAdapter(configuredSite(config), token, bad.request)).status, 'failed');
  }
  const get = mockRequests([json({ code: 0 })]);
  assert.equal((await executeAdapter(configuredSite({ protocol: 'custom', path: '/checkin', method: 'GET', successPath: 'code', successValue: 0 }), token, get.request)).status, 'success');
  assert.equal(get.calls[0].init.method, 'GET');
  assert.equal(get.calls[0].init.body, undefined);
});

test('configured adapters reject malformed or cross-origin configuration before sending credentials', async () => {
  const mock = mockRequests([]);
  const config: CheckinConfig = { protocol: 'custom', path: '//evil.example/claim', method: 'POST', successPath: 'success', successValue: true };
  for (const target of [
    configuredSite(config),
    configuredSite({ ...config, path: '/claim', successPath: '__proto__.success' }),
    configuredSite({ protocol: 'newapi' }, 'https://127.0.0.1'),
    configuredSite({ protocol: 'newapi' }, 'https://localhost'),
    { ...configuredSite({ protocol: 'newapi' }), checkin_config: '{invalid' },
  ]) {
    assert.equal((await executeAdapter(target, token, mock.request)).status, 'needs_action');
  }
  assert.equal(mock.calls.length, 0);
});

test('custom requests handle expired authorization, interactive verification and redirects without success', async () => {
  for (const [response, status] of [
    [json({ error: 'unauthorized' }, 401), 'needs_auth'],
    [new Response('<html>challenge</html>', { status: 403, headers: { 'Content-Type': 'text/html' } }), 'needs_action'],
    [json({ success: true }, 500), 'failed'],
    [new Response(null, { status: 302, headers: { Location: 'https://evil.example' } }), 'failed'],
  ] as const) {
    const mock = mockRequests([response]);
    const result = await executeAdapter(configuredSite({ protocol: 'custom', path: '/claim', method: 'POST', successPath: 'success', successValue: true }), token, mock.request);
    assert.equal(result.status, status);
    assert.equal(mock.calls[0].init.redirect, 'error');
  }
});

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
    json(envelope({ checked_in: true })),
  ]);
  const result = await executeAdapter(site('https://sub.omniai.cc'), token, mock.request);
  assert.equal(result.status, 'success');
  assert.match(result.message, /60/);
  assert.deepEqual(mock.calls.map(({ url, init }) => [url, init.method]), [
    ['https://sub.omniai.cc/api/checkin/status', 'GET'],
    ['https://sub.omniai.cc/api/checkin', 'POST'],
    ['https://sub.omniai.cc/api/checkin/status', 'GET'],
  ]);
  assert.equal(mock.calls[1].init.body, undefined);
});

test('OmniAI accepts decimal-string rewards and verifies completion after claiming', async () => {
  for (const target of [site('https://sub.omniai.cc'), configuredSite({ protocol: 'omniai' })]) {
    for (const [amount, displayed] of [['418.00000000', '418'], ['0.00000000', '0'], [60, '60'], [0, '0']] as const) {
      const mock = mockRequests([
        json(envelope({ checked_in: false, can_checkin: true, amount })),
        json(envelope({ amount, balance: '7574.40054440' })),
        json(envelope({ checked_in: true, amount })),
      ]);
      const result = await executeAdapter(target, token, mock.request);
      assert.equal(result.status, 'success');
      assert.equal(result.message, `签到成功，奖励 ${displayed}`);
      assert.deepEqual(mock.calls.map(({ url, init }) => [new URL(url).pathname, init.method]), [
        ['/api/checkin/status', 'GET'], ['/api/checkin', 'POST'], ['/api/checkin/status', 'GET'],
      ]);
    }
  }
});

test('OmniAI requires a confirmed completed status after a successful claim response', async () => {
  for (const status of [{ checked_in: false }, { checked_in: 'true' }, {}]) {
    const mock = mockRequests([
      json(envelope({ checked_in: false })),
      json(envelope({ amount: 60 })),
      json(envelope(status)),
    ]);
    assert.equal((await executeAdapter(site('https://sub.omniai.cc'), token, mock.request)).status, 'failed');
  }
});

test('OmniAI rejects malformed or negative claim rewards', async () => {
  for (const amount of ['', ' ', 'Infinity', 'NaN', '0x10', '60 USD', '-5.00', '9'.repeat(400), -5, null, {}, []]) {
    const mock = mockRequests([
      json(envelope({ checked_in: false })), json(envelope({ amount })), json(envelope({ checked_in: true })),
    ]);
    assert.equal((await executeAdapter(site('https://sub.omniai.cc'), token, mock.request)).status, 'failed');
  }
});

test('OmniAI keeps refreshed credentials when completion verification fails', async () => {
  const mock = mockRequests([
    json(envelope({ checked_in: false })),
    json(envelope({ amount: '418.00000000' })),
    json({ code: 'UNAUTHORIZED' }, 401),
    json(envelope({ access_token: 'verified-access', refresh_token: 'verified-refresh' })),
    json(envelope({ checked_in: false })),
  ]);
  const result = await executeAdapter(site('https://sub.omniai.cc'), { ...token, refreshToken: 'old-refresh' }, mock.request);
  assert.equal(result.status, 'failed');
  assert.equal(result.credential?.value, 'verified-access');
  assert.equal(result.credential?.refreshToken, 'verified-refresh');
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
    json(envelope({ checked_in: true })),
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
