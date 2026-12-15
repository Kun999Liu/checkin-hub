import type { CheckinConfig } from './checkin';

interface DefaultSite {
  name: string;
  url: string;
  mode: 'checkin' | 'login' | 'bookmark';
  adapter: 'sub2api' | 'agentrouter' | 'http' | 'none';
  checkinConfig: CheckinConfig | null;
}

export const defaultSites: readonly DefaultSite[] = [
  { name: '星驰 API', url: 'https://xingchiapi.com', mode: 'checkin', adapter: 'sub2api', checkinConfig: null },
  { name: 'OmniAI', url: 'https://sub.omniai.cc', mode: 'checkin', adapter: 'sub2api', checkinConfig: null },
  { name: '大肥鱼', url: 'https://apikey.casa', mode: 'checkin', adapter: 'sub2api', checkinConfig: null },
  { name: 'AgentRouter', url: 'https://agentrouter.org', mode: 'login', adapter: 'agentrouter', checkinConfig: null },
  { name: 'OpenMinds', url: 'https://openminds.one', mode: 'bookmark', adapter: 'none', checkinConfig: null },
  { name: 'NOFX', url: 'https://nofxone.com', mode: 'bookmark', adapter: 'none', checkinConfig: null },
  { name: '贾维斯公益站', url: 'https://jarvisai.to', mode: 'checkin', adapter: 'http', checkinConfig: { protocol: 'jarvis' } },
  { name: 'KeyRuo', url: 'https://keyruo.com', mode: 'bookmark', adapter: 'none', checkinConfig: null },
  { name: 'kunsubapi', url: 'https://sub.kunsubapi.com', mode: 'bookmark', adapter: 'none', checkinConfig: null },
];
