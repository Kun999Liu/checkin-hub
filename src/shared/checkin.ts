import { z } from 'zod';

export const checkinProtocols = ['sub2api', 'omniai', 'casa', 'jarvis', 'newapi', 'agentrouter', 'custom'] as const;
export type CheckinProtocol = typeof checkinProtocols[number];

// The balance table already stores these user-facing login results. Match
// explicit challenges only, never generic 403s, rate limits or endpoint errors.
export const loginChallenges = {
  turnstile: '登录需要 Turnstile 人机验证，请在凭据设置中改用 Bearer 登录令牌。',
  captcha: '密码登录需要验证码，请在凭据设置中改用登录令牌。',
  twoFactor: '站点要求双重验证，请打开网站完成登录',
} as const;

export function hasLoginChallenge(balance?: { status: string; message: string } | null) {
  return balance?.status === 'needs_action' && Object.values(loginChallenges).some(message => message === balance.message);
}

export function protocolSupportsPassword(protocol: CheckinProtocol): boolean {
  return protocol === 'sub2api'
    || protocol === 'omniai'
    || protocol === 'casa'
    || protocol === 'jarvis'
    || protocol === 'newapi'
    || protocol === 'agentrouter';
}

export interface CheckinConfig {
  protocol: CheckinProtocol;
  path?: string;
  method?: 'GET' | 'POST';
  body?: string;
  successPath?: string;
  successValue?: string | number | boolean | null;
}

export function validatePublicSiteUrl(value: string): URL {
  const url = new URL(value);
  const hostname = url.hostname.toLowerCase();
  const labels = hostname.split('.');
  const reserved = ['localhost', 'local', 'lan', 'internal', 'home', 'arpa', 'onion', 'invalid', 'test'];
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || hostname.length > 253 || labels.length < 2
    || !/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(labels.at(-1) ?? '')
    || labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    || reserved.includes(labels.at(-1) ?? '')) {
    throw new Error('请使用公网 HTTPS 域名，地址不能包含账号密码、自定义端口或内网地址');
  }
  return url;
}

export function resolveCheckinPath(origin: string, path: string): string {
  if (!path.startsWith('/') || path.startsWith('//') || /[\\#\r\n\t]/.test(path)) {
    throw new Error('签到接口必须使用本站以 / 开头的路径');
  }
  const target = new URL(path, origin);
  if (target.origin !== origin) throw new Error('签到接口必须与网站地址同源');
  return target.href;
}

export const checkinConfigSchema = z.object({
  protocol: z.enum(checkinProtocols),
  path: z.string().trim().min(1).max(1000).optional(),
  method: z.enum(['GET', 'POST']).optional(),
  body: z.string().trim().max(4000).optional(),
  successPath: z.string().trim().min(1).max(150).optional(),
  successValue: z.union([z.string().max(200), z.number(), z.boolean(), z.null()]).optional(),
}).strict().superRefine((config, context) => {
  if (config.protocol !== 'custom') {
    if (['path', 'method', 'body', 'successPath', 'successValue'].some((key) => key in config)) {
      context.addIssue({ code: 'custom', message: '预设协议无需填写自定义接口配置' });
    }
    return;
  }
  if (!config.path || !config.method || !config.successPath || config.successValue === undefined) {
    context.addIssue({ code: 'custom', message: '请完整填写签到路径、请求方式和成功判断' });
    return;
  }
  try {
    resolveCheckinPath('https://example.com', config.path);
  } catch {
    context.addIssue({ code: 'custom', path: ['path'], message: '签到接口必须使用本站以 / 开头的路径' });
  }
  if (!/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/.test(config.successPath)
    || config.successPath.split('.').some((part) => ['__proto__', 'prototype', 'constructor'].includes(part))) {
    context.addIssue({ code: 'custom', path: ['successPath'], message: '成功字段路径格式无效' });
  }
  if (config.body) {
    if (config.method === 'GET') context.addIssue({ code: 'custom', path: ['body'], message: 'GET 请求不能携带请求体' });
    try {
      JSON.parse(config.body);
    } catch {
      context.addIssue({ code: 'custom', path: ['body'], message: '请求体必须是有效 JSON' });
    }
  }
});
