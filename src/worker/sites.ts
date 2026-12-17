import type { Adapter, Mode, SiteRow } from './types';
import { checkinConfigSchema, protocolSupportsPassword, validatePublicSiteUrl, type CheckinConfig } from '../shared/checkin';

const adapters: Record<string, Adapter> = {
  'https://xingchiapi.com': 'sub2api',
  'https://sub.omniai.cc': 'sub2api',
  'https://apikey.casa': 'sub2api',
  'https://agentrouter.org': 'agentrouter',
};

export class SiteValidationError extends Error {}

export function readCheckinConfig(value: string | null | undefined): CheckinConfig | null {
  return value ? checkinConfigSchema.parse(JSON.parse(value)) : null;
}

export function supportsBalance(site: SiteRow): boolean {
  if (site.mode === 'bookmark') return false;
  if (site.adapter === 'sub2api') return true;
  const config = readCheckinConfig(site.checkin_config);
  return site.adapter === 'http' && ['sub2api', 'omniai', 'casa', 'jarvis', 'newapi'].includes(config?.protocol ?? '');
}

export function supportsPassword(site: Pick<SiteRow, 'adapter' | 'checkin_config'>): boolean {
  if (site.adapter === 'agentrouter' || site.adapter === 'sub2api') return true;
  if (site.adapter !== 'http') return false;
  try {
    const config = readCheckinConfig(site.checkin_config);
    return Boolean(config && protocolSupportsPassword(config.protocol));
  } catch {
    return false;
  }
}

export function resolveSite(value: string, mode: Mode, config?: CheckinConfig | null): { url: string; adapter: Adapter } {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('请使用不含账号密码的 HTTPS 网站地址');
  if (mode === 'bookmark') return { url: url.href.replace(/\/$/, ''), adapter: 'none' };
  if (config) {
    const normalized = checkinConfigSchema.parse(config);
    try {
      validatePublicSiteUrl(value);
    } catch (error) {
      throw new SiteValidationError(error instanceof Error ? error.message : '请使用有效的公网 HTTPS 网站地址');
    }
    if (mode === 'account') {
      if (!['sub2api', 'omniai', 'casa', 'jarvis', 'newapi'].includes(normalized.protocol)) {
        throw new SiteValidationError('该网站所选协议尚不支持余额查询');
      }
      return { url: url.origin, adapter: 'http' };
    }
    if ((normalized.protocol === 'agentrouter') !== (mode === 'login')) {
      throw new SiteValidationError('该网站与所选签到方式不匹配');
    }
    return { url: url.origin, adapter: normalized.protocol === 'agentrouter' ? 'agentrouter' : 'http' };
  }
  if (mode === 'account') {
    validatePublicSiteUrl(value);
    const adapter = adapters[url.origin];
    if (adapter === 'sub2api') return { url: url.origin, adapter };
    throw new SiteValidationError('该网站查询余额需要先选择支持的余额协议');
  }
  const adapter = adapters[url.origin];
  if (!adapter) throw new Error('该网站尚未适配自动签到，请先作为网站记录添加');
  if ((adapter === 'agentrouter' && mode !== 'login') || (adapter === 'sub2api' && mode !== 'checkin')) {
    throw new Error('该网站与所选签到方式不匹配');
  }
  return { url: url.origin, adapter };
}

export function localDay(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

export function localHour(date = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' }).format(date));
}
