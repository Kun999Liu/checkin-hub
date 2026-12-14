import type { Adapter, Mode } from './types';

const adapters: Record<string, Adapter> = {
  'https://xingchiapi.com': 'sub2api',
  'https://sub.omniai.cc': 'sub2api',
  'https://apikey.casa': 'sub2api',
  'https://agentrouter.org': 'agentrouter',
};

export function resolveSite(value: string, mode: Mode): { url: string; adapter: Adapter } {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('请使用不含账号密码的 HTTPS 网站地址');
  if (mode === 'bookmark') return { url: url.href.replace(/\/$/, ''), adapter: 'none' };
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
