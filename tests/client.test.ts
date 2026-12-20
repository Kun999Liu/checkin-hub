import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CheckinBeforeBalance, ConfirmModal, CredentialsModal, RunRow, SiteCard } from '../src/client/components.tsx';
import { buildHistoryCsv } from '../src/client/history-export.ts';
import { BALANCE_STALE_AFTER_MS, canRefreshBalance, getBalanceDelta, getBalanceSummary, intersectSitesById, isBalanceStale, isSiteComplete, needsSiteAttention, reconcileRunningBatchResults, requiresInteractiveVerification, supportsPasswordLogin } from '../src/client/site-state.ts';
import { loginChallenges } from '../src/shared/checkin.ts';
import { HistoryPanel } from '../src/client/HistoryPanel.tsx';
import type { Site } from '../src/client/types.ts';

const site: Site = {
  id: 'balance-display', name: '余额站点', url: 'https://example.com',
  mode: 'account', adapter: 'http', checkinConfig: { protocol: 'sub2api' },
  enabled: true, autoEnabled: false, credentialConfigured: true,
  credentialKind: 'bearer', hasRefreshToken: false, credentialExpiresAt: null,
  balanceSupported: true, balance: null, userId: null,
  lastCheckinBalance: null,
  status: 'idle', lastRunAt: null, lastSuccessAt: null, lastMessage: null, todayStatus: null,
};

test('site cards display balances rounded to exactly two decimal places', () => {
  for (const [value, currency, expected] of [
    [6091.8191391, 'USD', '$6,091.82'],
    [300, 'USD', '$300.00'],
    [0, 'USD', '$0.00'],
    [0.00000001, 'USD', '$0.00'],
    [-0.526, 'USD', '-$0.53'],
    [1250000, 'quota', '1,250,000.00 额度'],
    [12.3456, 'quota', '12.35 额度'],
  ] as const) {
    const markup = renderToStaticMarkup(createElement(SiteCard, {
      site: { ...site, balance: { siteId: site.id, status: 'success', message: '余额已更新', value, currency, checkedAt: '2026-12-16T01:00:00.000Z' } },
      busy: false, running: false, refreshingBalance: false,
      onCheckin() {}, onRefreshBalance() {}, onEdit() {},
      onCredentials() {}, onDelete() {}, onToggleEnabled() {},
    }));
    assert.equal(markup.match(/<span class="balance-number">([^<]+)<\/span>/)?.[1], expected.replace(/ 额度$/, ''));
    assert.equal(markup.includes('<span class="balance-unit">额度</span>'), currency === 'quota');
  }
});

test('balance summary separates currencies and includes last known values with stale counts', () => {
  const now = Date.parse('2026-12-20T12:00:00.000Z');
  const summary = getBalanceSummary([
    { ...site, id: 'usd-fresh', balance: { siteId: 'usd-fresh', status: 'success', message: '', value: 12.5, currency: 'USD', checkedAt: new Date(now - 1000).toISOString() } },
    { ...site, id: 'usd-failed', balance: { siteId: 'usd-failed', status: 'needs_auth', message: '登录失效', value: 88, currency: 'USD', checkedAt: new Date(now - BALANCE_STALE_AFTER_MS - 1).toISOString(), lastSuccess: { value: 88, currency: 'USD', checkedAt: new Date(now - BALANCE_STALE_AFTER_MS - 1).toISOString() } } },
    { ...site, id: 'quota', balance: { siteId: 'quota', status: 'success', message: '', value: 5000, currency: 'quota', checkedAt: new Date(now).toISOString() } },
    { ...site, id: 'bookmark', mode: 'bookmark', balance: { siteId: 'bookmark', status: 'success', message: '', value: 900, currency: 'USD', checkedAt: new Date(now).toISOString() } },
    { ...site, id: 'empty', balance: null },
  ], now);
  assert.deepEqual(summary, {
    USD: { value: 100.5, count: 2, staleCount: 1 },
    quota: { value: 5000, count: 1, staleCount: 0 },
  });
});

test('check-in result keeps the balance captured before execution', () => {
  const markup = renderToStaticMarkup(createElement(CheckinBeforeBalance, {
    balance: { siteId: site.id, status: 'success', message: 'updated', value: 12.5, currency: 'USD', checkedAt: '2026-12-17T01:00:00.000Z' },
  }));
  assert.match(markup, /签到前余额 \$12\.50/);
  assert.match(markup, /更新于/);
  const hidden = renderToStaticMarkup(createElement(CheckinBeforeBalance, {
    balance: { siteId: site.id, status: 'success', message: 'updated', value: 12.5, currency: 'USD', checkedAt: '2026-12-17T01:00:00.000Z' },
    hideBalances: true,
  }));
  assert.match(hidden, /签到前余额 ••••/);
  assert.doesNotMatch(hidden, /12\.50/);
  const hiddenStale = renderToStaticMarkup(createElement(CheckinBeforeBalance, {
    balance: {
      siteId: site.id, status: 'needs_auth', message: '登录凭据已失效', value: null, currency: null,
      checkedAt: '2026-12-17T02:00:00.000Z',
      lastSuccess: { value: 87.65, currency: 'USD', checkedAt: '2026-12-17T01:00:00.000Z' },
    },
    hideBalances: true,
  }));
  assert.match(hiddenStale, /签到前余额 ••••/);
  assert.match(hiddenStale, /最近成功于/);
  assert.doesNotMatch(hiddenStale, /87\.65/);
  const unavailable = renderToStaticMarkup(createElement(CheckinBeforeBalance, { balance: null }));
  assert.match(unavailable, /签到前余额 未能获取/);
  const verificationRequired = renderToStaticMarkup(createElement(CheckinBeforeBalance, {
    balance: { siteId: site.id, status: 'needs_action', message: '站点要求完成验证码', value: null, currency: null, checkedAt: '2026-12-17T01:00:00.000Z' },
  }));
  assert.match(verificationRequired, /站点要求完成验证码/);
});

test('stale successful balances stay visible, show a refresh cue, and enter attention filtering', () => {
  const now = Date.parse('2026-12-19T12:00:00.000Z');
  const fresh = { ...site, balance: { siteId: site.id, status: 'success' as const, message: '余额已更新', value: 50, currency: 'USD' as const, checkedAt: new Date(now - BALANCE_STALE_AFTER_MS).toISOString() } };
  const stale = { ...fresh, balance: { ...fresh.balance, checkedAt: new Date(now - BALANCE_STALE_AFTER_MS - 1).toISOString() } };
  assert.equal(isBalanceStale(fresh.balance, now), false);
  assert.equal(isBalanceStale(stale.balance, now), true);
  assert.equal(isBalanceStale({ ...fresh.balance, checkedAt: 'not-a-date' }, now), true);
  assert.equal(needsSiteAttention(fresh, now), false);
  assert.equal(needsSiteAttention(stale, now), true);
  assert.equal(needsSiteAttention({ ...stale, enabled: false }, now), false);

  const staleForRendering = { ...fresh, balance: { ...fresh.balance, checkedAt: new Date(Date.now() - BALANCE_STALE_AFTER_MS - 1).toISOString() } };
  const markup = renderToStaticMarkup(createElement(SiteCard, {
    site: staleForRendering, busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.match(markup, /需刷新余额/);
  assert.match(markup, /余额超过 24 小时未刷新/);
  assert.match(markup, /\$50\.00/);
});

test('a failed balance refresh keeps the last successful amount visible with its failure state', () => {
  const markup = renderToStaticMarkup(createElement(SiteCard, {
    site: {
      ...site,
      balance: {
        siteId: site.id, status: 'needs_auth', message: '登录凭据已失效', value: null, currency: null,
        checkedAt: '2026-12-20T03:00:00.000Z',
        lastSuccess: { value: 88.25, currency: 'USD', checkedAt: '2026-12-19T03:00:00.000Z' },
      },
    },
    busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.match(markup, /\$88\.25/);
  assert.match(markup, /需要更新凭据/);
  assert.match(markup, /上次成功于/);
  assert.match(markup, /本次查询失败：登录凭据已失效/);
});

test('site card privacy mode masks current and pre-check-in amounts', () => {
  const markup = renderToStaticMarkup(createElement(SiteCard, {
    site: {
      ...site,
      mode: 'checkin',
      lastRunAt: '2026-12-20T03:00:00.000Z',
      balance: { siteId: site.id, status: 'success', message: 'updated', value: 88.25, currency: 'USD', checkedAt: '2026-12-20T03:00:00.000Z' },
      lastCheckinBalance: { siteId: site.id, status: 'success', message: 'captured', value: 75, currency: 'USD', checkedAt: '2026-12-20T02:59:00.000Z' },
    },
    busy: false, running: false, refreshingBalance: false, hideBalances: true,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.equal(markup.match(/••••/g)?.length, 2);
  assert.doesNotMatch(markup, /88\.25|75\.00|13\.25/);
  assert.match(markup, /较最近签到前金额已隐藏/);
});

test('pre-check-in balances show quota units and explain failed lookups once', () => {
  const checkedAt = '2026-12-17T01:00:00.000Z';
  const quota = renderToStaticMarkup(createElement(CheckinBeforeBalance, {
    balance: { siteId: site.id, status: 'success', message: '签到前余额', value: 1250, currency: 'quota', checkedAt },
  }));
  assert.match(quota, /签到前余额 1,250\.00 额度 · 更新于/);
  for (const label of ['签到前余额', '最近签到前余额']) {
    const unavailable = renderToStaticMarkup(createElement(CheckinBeforeBalance, {
      label, emptyLabel: '尚未记录',
      balance: { siteId: site.id, status: 'failed', message: '签到前余额未能获取', value: null, currency: null, checkedAt },
    }));
    assert.ok(unavailable.includes(label + ' 未能获取 · 查询于'));
    assert.equal(unavailable.match(/签到前余额/g)?.length, 1);
  }
});

test('site card keeps the latest pre-check-in balance visible', () => {
  const markup = renderToStaticMarkup(createElement(SiteCard, {
    site: { ...site, mode: 'checkin', lastRunAt: '2026-12-17T01:00:00.000Z', lastCheckinBalance: { siteId: site.id, status: 'success', message: 'captured', value: 35, currency: 'USD', checkedAt: '2026-12-17T01:00:00.000Z' } },
    busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.match(markup, /最近签到前余额 \$35\.00/);
  const empty = renderToStaticMarkup(createElement(SiteCard, {
    site: { ...site, mode: 'checkin' },
    busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.doesNotMatch(empty, /最近签到前余额/);
});

test('site card explains current balance change without calling it a reward', () => {
  const markup = renderToStaticMarkup(createElement(SiteCard, {
    site: {
      ...site,
      mode: 'checkin',
      lastRunAt: '2026-12-17T01:00:00.000Z',
      lastCheckinBalance: { siteId: site.id, status: 'success', message: 'captured', value: 35, currency: 'USD', checkedAt: '2026-12-17T01:00:00.000Z' },
      balance: { siteId: site.id, status: 'success', message: 'updated', value: 40, currency: 'USD', checkedAt: '2026-12-17T01:00:05.000Z' },
    },
    busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.match(markup, /较最近签到前 \+\$5\.00/);
  assert.match(markup, /可能包含签到后的使用或调整/);

  const before = { siteId: site.id, status: 'success' as const, message: '', value: 35, currency: 'USD' as const, checkedAt: '2026-12-17T01:00:00.000Z' };
  assert.equal(getBalanceDelta({ ...before, value: 40, checkedAt: '2026-12-17T00:59:59.000Z' }, before), null);
  assert.equal(getBalanceDelta(before, before), null);
  assert.equal(getBalanceDelta({ ...before, value: 40 }, before), null);
  assert.equal(getBalanceDelta({ ...before, checkedAt: '2026-12-17T01:00:01.000Z' }, before), 0);
  assert.equal(getBalanceDelta({ ...before, value: -0, checkedAt: '2026-12-17T01:00:01.000Z' }, { ...before, value: 0 }), 0);
  assert.equal(getBalanceDelta({ ...before, value: 40, currency: 'quota' }, before), null);
  assert.equal(getBalanceDelta({ ...before, value: 40, checkedAt: '2026-12-17T01:00:01.000Z' }, before), 5);
});

test('balance changes distinguish small movements from an unchanged balance', () => {
  const before = { siteId: site.id, status: 'success' as const, message: '', value: 35, checkedAt: '2026-12-17T01:00:00.000Z' };
  for (const [value, currency, expected] of [
    [35.00001, 'USD', '增加不足 $0.01'],
    [34.99999, 'USD', '减少不足 $0.01'],
    [35, 'USD', '$0.00'],
    [35.001, 'quota', '增加不足 0.01 额度'],
    [32, 'quota', '-3.00 额度'],
  ] as const) {
    const markup = renderToStaticMarkup(createElement(SiteCard, {
      site: {
        ...site, mode: 'checkin', lastRunAt: before.checkedAt, lastCheckinBalance: { ...before, currency },
        balance: { ...before, value, currency, checkedAt: '2026-12-17T01:00:05.000Z' },
      },
      busy: false, running: false, refreshingBalance: false,
      onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
    }));
    assert.ok(markup.includes('较最近签到前 ' + expected));
    assert.doesNotMatch(markup, /较最近签到前 [+-]\$?0\.00/);
  }
});

test('historical run rows display the stored pre-check-in balance', () => {
  const run = {
    id: 'history-balance', siteId: site.id, siteName: site.name, status: 'success', message: '签到成功',
    trigger: 'manual' as const, startedAt: '2026-12-17T01:30:00.000Z', finishedAt: '2026-12-17T01:30:01.000Z', day: '2026-12-17',
    balanceBefore: { siteId: site.id, status: 'success' as const, message: '签到前余额', value: 35, currency: 'USD' as const, checkedAt: '2026-12-17T01:00:00.000Z' },
  }
  const markup = renderToStaticMarkup(createElement(RunRow, { run }));
  assert.match(markup, /签到前余额 \$35\.00/);
  const hidden = renderToStaticMarkup(createElement(RunRow, { run, hideBalances: true }));
  assert.match(hidden, /签到前余额 ••••/);
  assert.doesNotMatch(hidden, /35\.00/);
});

test('history privacy mode masks snapshots and warns that CSV remains unmasked', () => {
  const run = {
    id: 'history-private', siteId: site.id, siteName: site.name, status: 'success', message: '签到成功',
    trigger: 'manual' as const, startedAt: '2026-12-17T01:30:00.000Z', finishedAt: '2026-12-17T01:30:01.000Z', day: '2026-12-17',
    balanceBefore: { siteId: site.id, status: 'success' as const, message: '签到前余额', value: 35, currency: 'USD' as const, checkedAt: '2026-12-17T01:00:00.000Z' },
  }
  const markup = renderToStaticMarkup(createElement(HistoryPanel, {
    runs: [run], sites: [site], hasMoreRuns: false, hideBalances: true, onOverview() {},
  }));
  assert.match(markup, /签到前余额 ••••/);
  assert.match(markup, /CSV 仍包含余额/);
  assert.doesNotMatch(markup, /35\.00/);
});

test('configured sites expose a clear safe link to open the provider directly', () => {
  const configured = renderToStaticMarkup(createElement(SiteCard, {
    site, busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.match(configured, /class="site-url site-url-credentialed" href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer"/);
  assert.match(configured, /打开网站/);

  const unconfigured = renderToStaticMarkup(createElement(SiteCard, {
    site: { ...site, credentialConfigured: false }, busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.doesNotMatch(unconfigured, /site-url-credentialed/);
});

test('attention filtering distinguishes disabled sites, bookmarks, authorization and failed balances', () => {
  const now = Date.parse('2026-12-16T01:00:00Z');
  assert.equal(needsSiteAttention(site, now), false);
  assert.equal(needsSiteAttention({ ...site, credentialConfigured: false }, now), true);
  assert.equal(needsSiteAttention({ ...site, enabled: false, credentialConfigured: false }, now), false);
  assert.equal(needsSiteAttention({ ...site, mode: 'bookmark', credentialConfigured: false }, now), false);
  assert.equal(needsSiteAttention({ ...site, credentialExpiresAt: '2026-12-15T00:00:00Z' }, now), true);
  assert.equal(needsSiteAttention({ ...site, credentialExpiresAt: '2026-12-15T00:00:00Z', hasRefreshToken: true }, now), false);
  assert.equal(needsSiteAttention({ ...site, mode: 'checkin', todayStatus: 'failed' }, now), true);
  assert.equal(needsSiteAttention({ ...site, url: 'https://xingchiapi.com', mode: 'checkin', credentialKind: 'password' }, now), true);
  assert.equal(needsSiteAttention({ ...site, balance: { siteId: site.id, status: 'failed', value: null, currency: null, message: '连接失败', checkedAt: '2026-12-16T00:00:00Z' } }, now), true);
  assert.equal(isSiteComplete({ ...site, mode: 'account', todayStatus: 'success' }), false);
  assert.equal(isSiteComplete({ ...site, mode: 'checkin', todayStatus: 'already' }), true);
});

test('batch site intersection preserves view order and excludes non-eligible accounts', () => {
  const first = { ...site, id: 'first', mode: 'checkin' as const };
  const second = { ...site, id: 'second', mode: 'checkin' as const };
  const visibleAccount = { ...site, id: 'account' };
  assert.deepEqual(
    intersectSitesById([second, visibleAccount, first], [first, second]).map((item) => item.id),
    ['second', 'first'],
  );
});

test('site cards expose accessible selection controls and selected styling', () => {
  const markup = renderToStaticMarkup(createElement(SiteCard, {
    site, selected: true, onToggleSelection() {},
    busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.match(markup, /site-card--selected/);
  assert.match(markup, /type="checkbox" aria-label="选择余额站点" checked=""/);
});

test('bulk site confirmation clearly states action and scope', () => {
  const markup = renderToStaticMarkup(createElement(ConfirmModal, {
    title: '停用 2 个网站？',
    message: '将停用所选 2 个网站；正在运行的签到不会被中断。',
    busy: false, confirmLabel: '确认停用', confirmTone: 'primary', icon: 'power',
    onClose() {}, onConfirm() {},
  }));
  assert.match(markup, /将停用所选 2 个网站/);
  assert.match(markup, /正在运行的签到不会被中断/);
  assert.match(markup, /确认停用/);
  assert.doesNotMatch(markup, /删除网站/);
});

test('password credentials show account login state without token expiry warnings', () => {
  const markup = renderToStaticMarkup(createElement(SiteCard, {
    site: { ...site, credentialKind: 'password', credentialExpiresAt: '2026-12-15T00:00:00Z', hasRefreshToken: false },
    busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.match(markup, /账号密码已保存/);
  assert.match(markup, /执行前自动登录/);
  assert.doesNotMatch(markup, /令牌已过期/);
  assert.doesNotMatch(markup, /令牌有效期/);
  assert.equal(needsSiteAttention({ ...site, credentialKind: 'password', credentialExpiresAt: '2026-12-15T00:00:00Z' }, Date.parse('2026-12-16T01:00:00Z')), false);
  assert.equal(supportsPasswordLogin({ adapter: 'http', checkinConfig: { protocol: 'sub2api' } }), true);
  assert.equal(supportsPasswordLogin({ adapter: 'http', checkinConfig: { protocol: 'jarvis' } }), true);
  assert.equal(supportsPasswordLogin({ adapter: 'http', checkinConfig: { protocol: 'newapi' } }), true);
  assert.equal(supportsPasswordLogin({ adapter: 'http', checkinConfig: { protocol: 'custom' } }), false);
  assert.equal(supportsPasswordLogin({ adapter: 'none', checkinConfig: null }), false);
});

test('password logins blocked by interactive verification are not marked automation ready', () => {
  for (const url of ['https://xingchiapi.com', 'https://openminds.one', 'https://jarvisai.to']) {
    assert.equal(requiresInteractiveVerification({ url, credentialKind: 'password' }), true);
    assert.equal(requiresInteractiveVerification({ url, credentialKind: 'bearer' }), false);
  }
  assert.equal(requiresInteractiveVerification({ url: 'https://sub.omniai.cc', credentialKind: 'password' }), false);
  assert.equal(requiresInteractiveVerification({ url: 'https://xingchiapi.com', credentialKind: 'bearer' }), false);
});

test('site card directs blocked password logins to token setup', () => {
  const markup = renderToStaticMarkup(createElement(SiteCard, {
    site: { ...site, name: '星驰 API', url: 'https://xingchiapi.com', mode: 'checkin', credentialKind: 'password', lastRunAt: '2026-12-17T01:00:00.000Z' },
    busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.match(markup, /改用令牌/);
  assert.doesNotMatch(markup, /立即签到/);
  assert.match(markup, /disabled=""[^>]*aria-label="刷新星驰 API余额"/);

  const accountMarkup = renderToStaticMarkup(createElement(SiteCard, {
    site: { ...site, url: 'https://xingchiapi.com', credentialKind: 'password' },
    busy: false, running: false, refreshingBalance: false,
    onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
  }));
  assert.match(accountMarkup, /改用令牌/);
  assert.doesNotMatch(accountMarkup, /刷新余额/);
});

test('only refresh eligible balances in each scope and allow a successful password check to restore a site', () => {
  const challenge = { siteId: site.id, status: 'needs_action' as const, value: null, currency: null, message: loginChallenges.turnstile, checkedAt: '2026-12-17T01:20:00.000Z' };
  const blocked = { ...site, id: 'blocked', url: 'https://xingchiapi.com', mode: 'checkin' as const, credentialKind: 'password' as const, balance: challenge };
  const verified = { ...blocked, id: 'verified', balance: { ...challenge, status: 'success' as const, value: 7, currency: 'USD' as const, message: '已更新' } };
  const accounts: Site[] = [
    site, blocked, verified, { ...site, enabled: false }, { ...site, credentialConfigured: false },
    { ...site, balanceSupported: false }, { ...site, status: 'running' }, { ...site, mode: 'bookmark' },
  ];
  assert.deepEqual(accounts.filter(canRefreshBalance), [site, verified]);
  assert.deepEqual(intersectSitesById([blocked, verified], accounts.filter(canRefreshBalance)), [verified]);
  const password = { ...blocked, url: 'https://example.com' };
  for (const message of Object.values(loginChallenges)) {
    const target = { ...password, balance: { ...challenge, message } };
    const markup = renderToStaticMarkup(createElement(SiteCard, {
      site: target, busy: false, running: false, refreshingBalance: false,
      onCheckin() {}, onRefreshBalance() {}, onEdit() {}, onCredentials() {}, onDelete() {}, onToggleEnabled() {},
    }));
    assert.equal((markup.match(/改用令牌<\/button>/g) ?? []).length, 1);
    assert.match(markup, /重新验证<\/button>/);
    assert.equal(canRefreshBalance(target), false);
    assert.equal(canRefreshBalance({ ...target, credentialKind: 'bearer' }), true);
  }
  assert.equal(requiresInteractiveVerification({ ...blocked, balance: { ...challenge, message: '登录请求过于频繁，请稍后再试' } }), false);
  assert.equal(requiresInteractiveVerification({ ...password, balance: { ...challenge, message: '网站要求验证或用户 ID，请打开网站核实' } }), false);
});

test('password-capable sites default to the account password form with a fallback selector', () => {
  const markup = renderToStaticMarkup(createElement(CredentialsModal, {
    site: { ...site, credentialKind: 'bearer' },
    busy: false, onClose() {}, onSave: async () => {}, onClear: async () => {},
  }));
  assert.match(markup, /<option value="password" selected="">账号密码登录<\/option>/);
  assert.match(markup, /id="credential-kind"/);
  assert.match(markup, /Bearer 登录令牌/);
  assert.match(markup, /id="credential-username"/);
  assert.match(markup, /id="credential-password"/);
  assert.match(markup, /autocomplete="username"/i);
  assert.match(markup, /验证码或双重验证/);
  assert.doesNotMatch(markup, /id="credential-value"/);

  const newApi = renderToStaticMarkup(createElement(CredentialsModal, {
    site: { ...site, checkinConfig: { protocol: 'newapi' }, credentialKind: 'cookie' },
    busy: false, onClose() {}, onSave: async () => {}, onClear: async () => {},
  }));
  assert.match(newApi, /id="credential-username"/);
  assert.match(newApi, /<option value="password" selected="">账号密码登录<\/option>/);
  assert.match(newApi, /<option value="cookie">登录 Cookie<\/option>/);
});

test('sites requiring interactive login offer a token first and keep password selectable', () => {
  for (const url of ['https://xingchiapi.com', 'https://openminds.one', 'https://jarvisai.to']) {
    const markup = renderToStaticMarkup(createElement(CredentialsModal, {
      site: { ...site, url, credentialKind: 'password' },
      busy: false, onClose() {}, onSave: async () => {}, onClear: async () => {},
    }));
    assert.match(markup, /Turnstile/);
    assert.match(markup, /<option value="bearer" selected="">/);
    assert.match(markup, /<option value="password">/);
    assert.match(markup, /id="credential-value"/);
    assert.doesNotMatch(markup, /id="credential-password"/);
  }
});

test('custom HTTP credentials keep token and cookie choices without a password option', () => {
  const markup = renderToStaticMarkup(createElement(CredentialsModal, {
    site: {
      ...site, checkinConfig: { protocol: 'custom', path: '/api/claim', method: 'POST', successPath: 'success', successValue: true }, credentialKind: null,
    },
    busy: false, onClose() {}, onSave: async () => {}, onClear: async () => {},
  }));
  assert.doesNotMatch(markup, /账号密码登录/);
  assert.match(markup, /id="credential-kind"/);
  assert.match(markup, /Bearer 登录令牌/);
  assert.match(markup, /登录 Cookie/);
  assert.match(markup, /id="credential-value"/);
});

test('batch results resolve lock collisions from dashboard status and remain retryable', () => {
  const pending = { siteId: site.id, status: 'running', message: '此网站正在执行，请稍候' };
  const previousRunAt = { [site.id]: '2026-12-16T00:00:00.000Z' };
  const completed = reconcileRunningBatchResults([pending], [
    { ...site, mode: 'checkin', status: 'success', todayStatus: 'success', lastRunAt: '2026-12-17T00:00:00.000Z', lastMessage: '签到成功' },
  ], previousRunAt);
  assert.deepEqual(completed, [{ siteId: site.id, status: 'success', message: '签到成功' }]);
  assert.deepEqual(reconcileRunningBatchResults([pending], [{ ...site, status: 'running', todayStatus: 'running' }], previousRunAt), [
    { ...pending, message: '正在执行签到。' },
  ]);
  const previousFailure = reconcileRunningBatchResults([pending], [{ ...site, status: 'failed', todayStatus: 'failed', lastRunAt: previousRunAt[site.id], lastMessage: '上次凭据错误' }], previousRunAt);
  assert.equal(previousFailure[0].status, 'running');
  assert.match(previousFailure[0].message, /等待本次/);
  assert.equal(reconcileRunningBatchResults([pending], [{ ...site, status: 'idle', todayStatus: null, lastRunAt: previousRunAt[site.id] }], previousRunAt)[0].status, 'running');
  const released = reconcileRunningBatchResults([pending], [{ ...site, lastRunAt: previousRunAt[site.id] }], previousRunAt, false);
  assert.equal(released[0].status, 'failed');
  assert.match(released[0].message, /本次未签到，请重试/);
  const balanceBefore = { siteId: site.id, status: 'success' as const, value: 0, currency: 'USD' as const, checkedAt: '2026-12-17T00:00:00.000Z', message: '签到前余额' };
  const running = { ...site, status: 'running' as const, lastRunAt: '2026-12-17T00:00:00.000Z', lastCheckinBalance: balanceBefore };
  assert.deepEqual(reconcileRunningBatchResults([pending], [running], previousRunAt)[0].balanceBefore, balanceBefore);
  assert.equal(reconcileRunningBatchResults([pending], [{ ...running, lastRunAt: previousRunAt[site.id] }], previousRunAt)[0].balanceBefore, undefined);
});

test('history groups records by Shanghai calendar day and exposes filtering controls', () => {
  const markup = renderToStaticMarkup(createElement(HistoryPanel, {
    runs: [{ id: 'history-1', siteId: site.id, siteName: site.name, status: 'success', message: '签到成功', trigger: 'scheduled', startedAt: '2026-12-15T16:30:00.000Z', finishedAt: '2026-12-15T16:30:01.000Z', day: '2026-12-16' }],
    sites: [site], hasMoreRuns: false,
    onOverview() {},
  }));
  assert.match(markup, /2026年12月16日/);
  assert.match(markup, /运行结果/);
  assert.match(markup, /签到失败/);
  assert.match(markup, /需更新凭据/);
  assert.match(markup, /需人工处理/);
  assert.match(markup, /触发方式/);
  assert.match(markup, /已加载全部记录/);
  assert.match(markup, /未保存的历史记录无法补算/);
  assert.match(markup, /00:30/);

  const unsupportedMarkup = renderToStaticMarkup(createElement(HistoryPanel, {
    runs: [{ id: 'history-unsupported', siteId: site.id, siteName: site.name, status: 'success', message: '签到成功', trigger: 'scheduled', startedAt: '2026-12-15T16:30:00.000Z', finishedAt: '2026-12-15T16:30:01.000Z', day: '2026-12-16' }],
    sites: [{ ...site, balanceSupported: false }], hasMoreRuns: false,
    onOverview() {},
  }));
  assert.doesNotMatch(unsupportedMarkup, /未保存的历史记录无法补算/);
});

test('history offers cursor-based loading when older records are available', () => {
  const markup = renderToStaticMarkup(createElement(HistoryPanel, {
    runs: [{ id: 'history-2', siteId: site.id, siteName: site.name, status: 'failed', message: '连接失败', trigger: 'manual', startedAt: '2026-12-17T01:30:00.000Z', finishedAt: '2026-12-17T01:30:01.000Z', day: '2026-12-17' }],
    sites: [site], hasMoreRuns: true,
    onOverview() {},
  }));
  assert.match(markup, /还有更早记录/);
  assert.match(markup, /加载更早记录/);
  assert.match(markup, /最多加载 100 条/);
});

test('history CSV exports Beijing timestamps and neutralizes spreadsheet formulas', () => {
  const csv = buildHistoryCsv([{
    id: 'history-csv', siteId: site.id, siteName: '\t=HYPERLINK("https://example.com")',
    status: 'failed', message: '请求失败, "请重试"\n稍后再试', trigger: 'manual',
    startedAt: '2026-12-17T01:30:00.000Z', finishedAt: '2026-12-17T01:30:01.000Z', day: '2026-12-17',
    balanceBefore: { siteId: site.id, status: 'success', message: '签到前余额', value: 35, currency: 'USD', checkedAt: '2026-12-17T01:00:00.000Z' },
  }]);
  assert.match(csv, /"网站","运行时间（北京时间）","运行结果","触发方式","结果说明","签到前余额"/);
  assert.match(csv, /"'\t=HYPERLINK\(""https:\/\/example\.com""\)"/);
  assert.match(csv, /"2026-12-17 09:30:00"/);
  assert.match(csv, /"请求失败, ""请重试""\n稍后再试"/);
  assert.match(csv, /"\$35\.00"/);
});

test('history CSV distinguishes raw quota from dollar amounts', () => {
  const csv = buildHistoryCsv([{
    id: 'history-quota', siteId: site.id, siteName: site.name,
    status: 'success', message: '签到成功', trigger: 'scheduled',
    startedAt: '2026-12-17T01:30:00.000Z', finishedAt: '2026-12-17T01:30:01.000Z', day: '2026-12-17',
    balanceBefore: { siteId: site.id, status: 'success', message: '签到前余额', value: 1250, currency: 'quota', checkedAt: '2026-12-17T01:00:00.000Z' },
  }]);
  assert.match(csv, /"1,250\.00 额度"/);
});
