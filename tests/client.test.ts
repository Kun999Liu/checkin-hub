import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SiteCard } from '../src/client/components.tsx';
import type { Site } from '../src/client/types.ts';

const site: Site = {
  id: 'balance-display', name: '余额站点', url: 'https://example.com',
  mode: 'account', adapter: 'http', checkinConfig: { protocol: 'sub2api' },
  enabled: true, autoEnabled: false, credentialConfigured: true,
  credentialKind: 'bearer', hasRefreshToken: false, credentialExpiresAt: null,
  balanceSupported: true, balance: null, userId: null,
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
    assert.equal(markup.match(/<strong class="balance-value">([^<]+)<\/strong>/)?.[1], expected);
  }
});
