import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import type { BalanceResult, CheckinResult, Credential, SiteRow } from '../src/worker/types.ts';

let runtime: Miniflare;
let redirectResponse = false;
let omniaiCheckedIn = false;
const outbound: Array<{ url: string; method: string; authorization: string | null }> = [];
const credential: Credential = { kind: 'bearer', value: 'workerd-test-only-token' };
const site: SiteRow = {
  id: 'workerd-test', name: 'Workerd check-in test', url: 'https://xingchiapi.com',
  mode: 'checkin', adapter: 'sub2api', enabled: 1, auto_enabled: 0,
  credential: null, credential_kind: null, has_refresh_token: 0, user_id: null,
  created_at: '2026-12-14T00:00:00Z',
};

before(async () => {
  const config = JSON.parse(await readFile('wrangler.jsonc', 'utf8'));
  const bundle = await build({
    stdin: {
      contents: `
        import { executeAdapter, queryBalance } from './src/worker/adapters.ts';
        export default {
          async fetch(request) {
            const { site, credential, balance } = await request.json();
            return Response.json(balance ? await queryBalance(site, credential) : await executeAdapter(site, credential));
          }
        };
      `,
      resolveDir: process.cwd(),
      sourcefile: 'workerd-test-entry.ts',
    },
    bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022',
  });
  runtime = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script: bundle.outputFiles[0].text,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags ?? [],
    outboundService: async (request) => {
      outbound.push({ url: request.url, method: request.method, authorization: request.headers.get('authorization') });
      if (redirectResponse) {
        return new Response(null, { status: 302, headers: { Location: 'https://redirect-target.example.com/claim' } });
      }
      const url = new URL(request.url);
      if (url.hostname === 'sub.omniai.cc') {
        if (request.method === 'POST') omniaiCheckedIn = true;
        return Response.json({ code: 0, data: request.method === 'POST'
          ? { amount: '60.00000000' }
          : { enabled: true, checked_in: omniaiCheckedIn, can_checkin: !omniaiCheckedIn, amount: '60.00000000' } });
      }
      if (url.hostname === 'apikey.casa') {
        return Response.json({ code: 0, data: { checked_in: request.method === 'POST', reward: 25 } });
      }
      if (url.hostname === 'agentrouter.org') {
        assert.equal(url.pathname, '/api/user/login');
        assert.equal(url.searchParams.get('turnstile'), '');
        assert.deepEqual(await request.json(), { username: 'workerd-test-account', password: 'workerd-test-only-password' });
        return Response.json({ success: true, data: { checked_in: true } });
      }
      if (url.hostname === 'newapi.example.com') {
        if (request.method === 'POST' && url.pathname === '/api/user/login') {
          assert.deepEqual(await request.json(), { username: 'workerd-test-account', password: 'workerd-test-only-password' });
          return Response.json(
            { success: true, data: { id: 42, checked_in: true } },
            { headers: { 'set-cookie': 'session=workerd-session; Path=/; HttpOnly' } },
          );
        }
        if (request.method === 'GET' && url.pathname === '/api/status') {
          return Response.json({ success: true, data: { quota_per_unit: 500000, display_in_currency: true } });
        }
        assert.equal(request.headers.get('new-api-user'), '42');
        if (request.method === 'GET' && url.pathname === '/api/user/self') {
          assert.equal(request.headers.get('cookie'), 'session=workerd-session');
          return Response.json({ success: true, data: { quota: 1250000 } });
        }
        return Response.json({ success: true, data: { quota: 5 } });
      }
      if (url.hostname === 'custom.example.com') {
        assert.deepEqual(await request.json(), { source: 'test' });
        return Response.json({ code: 0, data: { claimed: true } });
      }
      assert.equal(url.hostname, 'xingchiapi.com');
      return Response.json({
        code: 0,
        data: request.method === 'POST'
          ? { amount: 300, status: { enabled: true, claimed_today: true, total_count: 5 } }
          : { enabled: true, claimed_today: false, amount: 300, total_count: 4, total_amount: 1200 },
      });
    },
  }));
});

after(async () => { await runtime?.dispose(); });

async function runNativeCheckin(target = site, authorization = credential): Promise<CheckinResult> {
  const response = await runtime.dispatchFetch('https://checkin.test/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ site: target, credential: authorization }),
  });
  assert.equal(response.status, 200);
  return response.json() as Promise<CheckinResult>;
}

async function runNativeBalance(target = site, authorization = credential): Promise<BalanceResult> {
  const response = await runtime.dispatchFetch('https://checkin.test/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ site: target, credential: authorization, balance: true }),
  });
  assert.equal(response.status, 200);
  return response.json() as Promise<BalanceResult>;
}

test('native workerd fetch completes the real adapter GET and POST with deployed compatibility settings', async () => {
  outbound.length = 0;
  redirectResponse = false;
  const result = await runNativeCheckin();
  assert.equal(result.status, 'success');
  assert.equal(result.message, '签到成功，奖励 300');
  assert.deepEqual(outbound, [
    { url: 'https://xingchiapi.com/api/v1/user/checkin', method: 'GET', authorization: 'Bearer workerd-test-only-token' },
    { url: 'https://xingchiapi.com/api/v1/user/checkin', method: 'POST', authorization: 'Bearer workerd-test-only-token' },
  ]);
});

test('native workerd fetch rejects redirects without contacting the destination or reporting success', async () => {
  outbound.length = 0;
  redirectResponse = true;
  const result = await runNativeCheckin();
  assert.equal(result.status, 'failed');
  assert.deepEqual(outbound.map(({ url, method }) => ({ url, method })), [
    { url: 'https://xingchiapi.com/api/v1/user/checkin', method: 'GET' },
  ]);
  assert.ok(!outbound.some(({ url }) => url.startsWith('https://redirect-target.example.com')));
});

test('native workerd fetch keeps a New API login session cookie for balance without persisting it', async () => {
  outbound.length = 0;
  redirectResponse = false;
  const target: SiteRow = {
    ...site, url: 'https://newapi.example.com', mode: 'account', adapter: 'http',
    checkin_config: JSON.stringify({ protocol: 'newapi' }),
  };
  const authorization: Credential = { kind: 'password', value: '', username: 'workerd-test-account', password: 'workerd-test-only-password' };
  const result = await runNativeBalance(target, authorization);
  assert.equal(result.status, 'success');
  assert.equal(result.value, 2.5);
  assert.equal(result.currency, 'USD');
  assert.deepEqual(result.credential, authorization);
  assert.deepEqual(outbound.map(({ url, method }) => [url, method]), [
    ['https://newapi.example.com/api/user/login', 'POST'],
    ['https://newapi.example.com/api/user/self', 'GET'],
    ['https://newapi.example.com/api/status', 'GET'],
  ]);
});

const otherProtocols: Array<{ name: string; target: SiteRow; authorization?: Credential; calls: Array<[string, string]> }> = [
  {
    name: 'OmniAI',
    target: { ...site, url: 'https://sub.omniai.cc' },
    calls: [['https://sub.omniai.cc/api/checkin/status', 'GET'], ['https://sub.omniai.cc/api/checkin', 'POST'], ['https://sub.omniai.cc/api/checkin/status', 'GET']],
  },
  {
    name: 'APIKey.Casa',
    target: { ...site, url: 'https://apikey.casa' },
    calls: [['https://apikey.casa/api/v1/redeem/checkin', 'GET'], ['https://apikey.casa/api/v1/redeem/checkin', 'POST']],
  },
  {
    name: 'AgentRouter',
    target: { ...site, url: 'https://agentrouter.org', mode: 'login', adapter: 'agentrouter' },
    authorization: { kind: 'password', value: '', username: 'workerd-test-account', password: 'workerd-test-only-password' },
    calls: [['https://agentrouter.org/api/user/login?turnstile=', 'POST']],
  },
  {
    name: 'New API',
    target: { ...site, url: 'https://newapi.example.com', adapter: 'http', checkin_config: JSON.stringify({ protocol: 'newapi' }) },
    authorization: { ...credential, userId: '42' },
    calls: [['https://newapi.example.com/api/user/checkin', 'POST']],
  },
  {
    name: 'custom HTTP',
    target: { ...site, url: 'https://custom.example.com', adapter: 'http', checkin_config: JSON.stringify({
      protocol: 'custom', path: '/api/claim', method: 'POST', body: '{"source":"test"}', successPath: 'data.claimed', successValue: true,
    }) },
    calls: [['https://custom.example.com/api/claim', 'POST']],
  },
];

for (const { name, target, authorization, calls } of otherProtocols) {
  test(`native workerd fetch completes the ${name} adapter with deployed compatibility settings`, async () => {
    outbound.length = 0;
    redirectResponse = false;
    omniaiCheckedIn = false;
    const result = await runNativeCheckin(target, authorization);
    assert.equal(result.status, 'success');
    assert.deepEqual(outbound.map(({ url, method }) => [url, method]), calls);
    for (const call of outbound) {
      assert.equal(call.authorization, target.adapter === 'agentrouter' ? null : 'Bearer workerd-test-only-token');
    }
  });
}
