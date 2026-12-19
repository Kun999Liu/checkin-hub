import { resolveSite } from './sites';
import { checkinConfigSchema, loginChallenges, resolveCheckinPath } from '../shared/checkin';
import type { CheckinConfig, CheckinProtocol } from '../shared/checkin';
import type { BalanceResult, CheckinResult, Credential, Requester, SiteRow } from './types';

const REQUEST_TIMEOUT_MS = 12_000;

interface ApiReply {
  response: Response | null;
  body: unknown;
  isJson: boolean;
}

interface RunContext {
  credential: Credential;
  refreshed: boolean;
  persistedCredential?: Credential;
}

interface EndpointSet {
  statusPath: string;
  claimPath: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function adapterEndpoints(protocol: CheckinProtocol): EndpointSet {
  if (protocol === 'sub2api') {
    return {
      statusPath: '/api/v1/user/checkin',
      claimPath: '/api/v1/user/checkin',
    };
  }

  if (protocol === 'omniai') {
    return {
      statusPath: '/api/checkin/status',
      claimPath: '/api/checkin',
    };
  }

  return {
    statusPath: '/api/v1/redeem/checkin',
    claimPath: '/api/v1/redeem/checkin',
  };
}

function bearerHeaders(credential: Credential): HeadersInit {
  return {
    Accept: 'application/json',
    Authorization: `Bearer ${credential.value}`,
    'X-User-UI-Request': '1',
  };
}

async function fetchJson(request: Requester, url: string, init: RequestInit): Promise<ApiReply> {
  try {
    const response = await request(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    try {
      const body: unknown = await response.json();
      return { response, body, isJson: true };
    } catch {
      return { response, body: null, isJson: false };
    }
  } catch {
    return { response: null, body: null, isJson: false };
  }
}

function dataFrom(reply: ApiReply): Record<string, unknown> | null {
  if (!reply.isJson || !isRecord(reply.body) || reply.body.code !== 0 || !isRecord(reply.body.data)) {
    return null;
  }
  return reply.body.data;
}

function newApiQuotaInUsd(reply: ApiReply, quota: number): number | null {
  if (!reply.response?.ok || !isRecord(reply.body) || reply.body.success !== true || !isRecord(reply.body.data)) {
    return null;
  }

  const data = reply.body.data;
  const currency = isRecord(data.currency) ? data.currency : null;
  const displayTypes = [
    data.quota_display_type,
    data.quotaDisplayType,
    data.display_currency,
    data.displayCurrency,
    data.currency_code,
    data.currencyCode,
    currency?.quota_display_type,
    currency?.quotaDisplayType,
    currency?.display_currency,
    currency?.displayCurrency,
    currency?.currency_code,
    currency?.currencyCode,
    currency?.code,
    typeof data.currency === 'string' ? data.currency : undefined,
  ].filter((value): value is string => typeof value === 'string');
  const displaysUsd = displayTypes.length > 0
    ? data.display_in_currency !== false && displayTypes.every((value) => value.trim().toUpperCase() === 'USD')
    : data.display_in_currency === true;
  const quotaPerUnit = data.quota_per_unit ?? currency?.quota_per_unit ?? currency?.quotaPerUnit;

  if (!displaysUsd || typeof quotaPerUnit !== 'number' || !Number.isFinite(quotaPerUnit) || quotaPerUnit <= 0) {
    return null;
  }

  const value = quota / quotaPerUnit;
  return Number.isFinite(value) ? value : null;
}

function hasDuplicateReason(reply: ApiReply): boolean {
  if (!isRecord(reply.body)) return false;
  const reason = reply.body.reason;
  const code = reply.body.code;
  const message = reply.body.message;
  return reason === 'CHECKIN_ALREADY_CLAIMED'
    || code === 'CHECKIN_ALREADY_CLAIMED'
    || message === 'already claimed'
    || message === 'already checked in';
}

function isCaptchaReply(reply: ApiReply): boolean {
  if (reply.response?.headers.get('content-type')?.toLowerCase().includes('text/html')) return true;
  if (!isRecord(reply.body)) return false;

  const fields = [reply.body.code, reply.body.reason, reply.body.message];
  return fields.some((value) => typeof value === 'string' && /captcha|turnstile|challenge|verification|验证码|人机验证/i.test(value));
}

function amountMessage(data: Record<string, unknown>, prefix: string): string {
  const amount = typeof data.amount === 'number' && Number.isFinite(data.amount)
    ? data.amount
    : typeof data.reward === 'number' && Number.isFinite(data.reward)
      ? data.reward
      : null;
  return amount === null ? prefix : `${prefix} ${amount}`;
}

function resultWithCredential(context: RunContext, status: CheckinResult['status'], message: string): CheckinResult {
  return { status, message, credential: context.persistedCredential ?? context.credential };
}

type AuthFailure = {
  status: 'failed' | 'needs_auth' | 'needs_action';
  message: string;
  credential?: Credential;
};

type AuthContextResult =
  | { ok: true; context: RunContext }
  | { ok: false; result: AuthFailure };

type Login = typeof createSub2ApiContext;
type Authenticate = (login: Login, base: string) => Promise<AuthContextResult>;

// One instance per run. Only password authentication is shared, never endpoint
// results, so a failed balance lookup cannot suppress a valid check-in.
export function createCheckinSession(request: Requester = fetch) {
  let cached: {
    identity: Array<string | null | undefined>;
    login: Login;
    result: Promise<AuthContextResult>;
  } | undefined;

  function authenticateFor(site: SiteRow, credential: Credential): Authenticate {
    if (credential.kind !== 'password') {
      cached = undefined;
      return (login, base) => login(credential, request, base);
    }
    return (login, base) => {
      // The runner re-reads the site and decrypts a fresh object between steps.
      // Match both the stored credential version and its actual login fields.
      const identity = [
        site.owner_id, site.id, site.url, site.mode, site.adapter, site.checkin_config, base,
        site.credential, site.credential_kind, site.user_id,
        credential.username, credential.password, credential.value, credential.userId, credential.refreshToken,
      ];
      const previous = cached;
      if (previous?.login === login && identity.every((field, index) => field === previous.identity[index])) return previous.result;
      cached = { identity, login, result: login(credential, request, base) };
      return cached.result;
    };
  }

  return {
    queryBalance: (site: SiteRow, credential: Credential) =>
      queryBalanceInSession(site, request, authenticateFor(site, credential)),
    executeAdapter: (site: SiteRow, credential: Credential) =>
      executeInSession(site, credential, request, authenticateFor(site, credential)),
  };
}

function isInvalidCredentialMessage(value: unknown): boolean {
  return typeof value === 'string'
    && /(?:用户名|账号|邮箱|密码).{0,16}(?:错误|不正确|无效)|invalid (?:email|password|credentials)|incorrect (?:email|password|username)|wrong password|(?:user|account) (?:has been |is )?banned|用户已被封禁/i.test(value);
}

function verificationRequiredMessage(reply: ApiReply): string {
  if (reply.response?.status === 429) return '登录请求过于频繁，请稍后再试';
  const body = isRecord(reply.body) ? reply.body : {};
  const fields = [body.code, body.reason, body.message];
  if (fields.some(value => typeof value === 'string' && /turnstile/i.test(value))) return loginChallenges.turnstile;
  if (fields.some(value => typeof value === 'string' && /captcha|验证码|人机验证/i.test(value))) return loginChallenges.captcha;
  return '站点要求额外验证或拒绝访问，请在原站核实登录状态。';
}

function responseCookies(reply: ApiReply): string[] {
  const response = reply.response;
  if (!response) return [];
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const header = response.headers.get('set-cookie');
  return header ? [header] : [];
}

function sessionCookieFrom(reply: ApiReply): string | null {
  for (const header of responseCookies(reply)) {
    for (const item of header.split(/,(?=\s*[^;,=\s]+=)/)) {
      const match = /^session=([^;,\s]+)/.exec(item.trim());
      if (match) return `session=${match[1]}`;
    }
  }
  return null;
}

function newApiHeaders(credential: Credential): Headers {
  const headers = new Headers({ Accept: 'application/json' });
  if (credential.kind === 'bearer' && credential.value) headers.set('Authorization', `Bearer ${credential.value}`);
  else if (credential.kind === 'cookie' && credential.value) headers.set('Cookie', credential.value);
  if (credential.userId) headers.set('New-Api-User', credential.userId);
  return headers;
}

async function createSub2ApiContext(
  credential: Credential,
  request: Requester,
  base: string,
): Promise<AuthContextResult> {
  if (credential.kind === 'bearer' && credential.value) {
    return { ok: true, context: { credential, refreshed: false } };
  }
  if (credential.kind !== 'password' || !credential.username || !credential.password) {
    return {
      ok: false,
      result: { status: 'needs_auth', message: '请保存网站的 Bearer 令牌，或改用账号密码登录', credential },
    };
  }

  const reply = await fetchJson(request, base + '/api/v1/auth/login', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-User-UI-Request': '1' },
    body: JSON.stringify({ email: credential.username, password: credential.password }),
  });
  if (!reply.response) {
    return { ok: false, result: { status: 'failed', message: '无法连接登录服务，请稍后重试', credential } };
  }
  const body = reply.isJson && isRecord(reply.body) ? reply.body : null;
  const data = body ? (isRecord(body.data) ? body.data : body) : null;
  if (data && (data.requires_2fa === true || typeof data.temp_token === 'string')) {
    return { ok: false, result: { status: 'needs_action', message: loginChallenges.twoFactor, credential } };
  }
  if (isCaptchaReply(reply) || reply.response.status === 403 || reply.response.status === 429) {
    return { ok: false, result: { status: 'needs_action', message: verificationRequiredMessage(reply), credential } };
  }
  if (reply.response.status === 401) {
    return { ok: false, result: { status: 'needs_auth', message: '账号或密码不正确', credential } };
  }
  const businessError = body !== null && ((typeof body.code === 'number' && body.code !== 0) || body.success === false);
  if (businessError) {
    if (isInvalidCredentialMessage(body?.message) || isInvalidCredentialMessage(body?.reason)) {
      return { ok: false, result: { status: 'needs_auth', message: '账号或密码不正确', credential } };
    }
    return { ok: false, result: { status: 'failed', message: '登录请求未成功，请打开网站确认账号登录方式', credential } };
  }
  if (!reply.response.ok || !data || typeof data.access_token !== 'string' || !data.access_token) {
    return { ok: false, result: { status: 'failed', message: '登录响应无法识别，请打开网站确认账号登录方式', credential } };
  }
  return {
    ok: true,
    context: {
      credential: {
        kind: 'bearer',
        value: data.access_token,
        ...(typeof data.refresh_token === 'string' && data.refresh_token ? { refreshToken: data.refresh_token } : {}),
      },
      refreshed: false,
      persistedCredential: credential,
    },
  };
}

async function createNewApiContext(
  credential: Credential,
  request: Requester,
  base: string,
): Promise<AuthContextResult> {
  if ((credential.kind === 'bearer' || credential.kind === 'cookie') && credential.value) {
    return { ok: true, context: { credential, refreshed: false } };
  }
  if (credential.kind !== 'password' || !credential.username || !credential.password) {
    return {
      ok: false,
      result: { status: 'needs_auth', message: '请保存 New API 的登录令牌、Cookie，或改用账号密码登录', credential },
    };
  }

  const loginPath = base === 'https://agentrouter.org' ? '/api/user/login?turnstile=' : '/api/user/login';
  const reply = await fetchJson(request, base + loginPath, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: credential.username, password: credential.password }),
  });
  if (!reply.response) {
    return { ok: false, result: { status: 'failed', message: '无法连接登录服务，请稍后重试', credential } };
  }
  const body = reply.isJson && isRecord(reply.body) ? reply.body : null;
  const data = body && isRecord(body.data) ? body.data : null;
  if (data && (data.requires_2fa === true || data.two_factor_required === true || typeof data.temp_token === 'string')) {
    return { ok: false, result: { status: 'needs_action', message: loginChallenges.twoFactor, credential } };
  }
  if (isCaptchaReply(reply) || reply.response.status === 403 || reply.response.status === 429) {
    return { ok: false, result: { status: 'needs_action', message: verificationRequiredMessage(reply), credential } };
  }
  if (reply.response.status === 401) {
    return { ok: false, result: { status: 'needs_auth', message: '账号或密码不正确', credential } };
  }
  if (!reply.response.ok || !body || body.success === false) {
    if (body && (isInvalidCredentialMessage(body.message) || isInvalidCredentialMessage(body.reason))) {
      return { ok: false, result: { status: 'needs_auth', message: '账号或密码不正确', credential } };
    }
    return { ok: false, result: { status: 'failed', message: '登录请求未成功，请打开网站确认账号登录方式', credential } };
  }
  if (body.success !== true || !data) {
    return { ok: false, result: { status: 'failed', message: '登录响应无法识别，请打开网站确认账号登录方式', credential } };
  }

  const user = isRecord(data.user) ? data.user : null;
  const rawId = user?.id ?? data.id ?? data.user_id;
  const userId = typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId)
    : typeof rawId === 'string' && /^\d{1,32}$/.test(rawId) ? rawId : undefined;
  const sessionCookie = sessionCookieFrom(reply);
  const accessToken = typeof data.access_token === 'string' && data.access_token.trim() ? data.access_token.trim() : null;
  let effective: Credential;
  if (sessionCookie) {
    effective = { kind: 'cookie', value: sessionCookie, ...(userId ? { userId } : {}) };
  } else if (accessToken) {
    effective = {
      kind: 'bearer',
      value: accessToken,
      ...(userId ? { userId } : {}),
      ...(typeof data.refresh_token === 'string' && data.refresh_token ? { refreshToken: data.refresh_token } : {}),
    };
  } else {
    return { ok: false, result: { status: 'needs_action', message: '登录成功但站点未返回可用的登录会话，请打开网站完成登录', credential } };
  }
  return {
    ok: true,
    context: { credential: effective, refreshed: false, persistedCredential: credential },
  };
}

async function refreshCredential(
  request: Requester,
  base: string,
  context: RunContext,
): Promise<boolean> {
  if (context.refreshed || !context.credential.refreshToken) return false;

  context.refreshed = true;
  const reply = await fetchJson(request, `${base}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: context.credential.refreshToken }),
  });
  const data = dataFrom(reply);
  if (!reply.response?.ok || !data || typeof data.access_token !== 'string' || data.access_token.length === 0) {
    return false;
  }

  context.credential = {
    ...context.credential,
    value: data.access_token,
    refreshToken: typeof data.refresh_token === 'string' && data.refresh_token.length > 0
      ? data.refresh_token
      : context.credential.refreshToken,
  };
  return true;
}

async function requestSub2Api(
  request: Requester,
  base: string,
  path: string,
  method: 'GET' | 'POST',
  context: RunContext,
): Promise<ApiReply> {
  const send = () => fetchJson(request, `${base}${path}`, {
    method,
    headers: bearerHeaders(context.credential),
  });

  let reply = await send();
  if (reply.response?.status === 401 && await refreshCredential(request, base, context)) {
    reply = await send();
  }
  return reply;
}

function failedApiReply(reply: ApiReply, context: RunContext, duplicateOnConflict: boolean): CheckinResult | null {
  if (!reply.response) return resultWithCredential(context, 'failed', '无法连接签到服务，请稍后重试');

  if (duplicateOnConflict && reply.response.status === 409 && reply.isJson
    && isRecord(reply.body) && reply.body.code === 409) {
    return resultWithCredential(context, 'already', '今天已经签到');
  }
  if (hasDuplicateReason(reply)) return resultWithCredential(context, 'already', '今天已经签到');
  if (isCaptchaReply(reply) || reply.response.status === 403 || reply.response.status === 429) {
    return resultWithCredential(context, 'needs_action', '站点要求验证或当前账号没有签到权限');
  }
  if (reply.response.status === 401) {
    return resultWithCredential(context, 'needs_auth', '登录已过期，请更新凭据');
  }
  if (reply.response.status === 404 || reply.response.status === 405) {
    return resultWithCredential(context, 'needs_action', `所选签到接口不存在或请求方式不受支持（HTTP ${reply.response.status}），请检查签到协议`);
  }
  if (!reply.isJson) {
    return resultWithCredential(context, 'failed', '签到服务返回了无法识别的响应');
  }
  if (!reply.response.ok) return resultWithCredential(context, 'failed', '签到服务暂时不可用，请稍后重试');
  if (isRecord(reply.body) && (reply.body.code !== 0 || reply.body.success === false)) {
    return resultWithCredential(context, 'failed', '签到请求未成功，请稍后重试');
  }
  return null;
}

async function executeSub2Api(
  authenticate: Authenticate,
  request: Requester,
  resolvedUrl: string,
  protocol: CheckinProtocol,
): Promise<CheckinResult> {
  const endpoints = adapterEndpoints(protocol);
  const auth = await authenticate(createSub2ApiContext, resolvedUrl);
  if (!auth.ok) return auth.result;
  const context = auth.context;
  const isOmniAi = protocol === 'omniai';
  const isXingchi = protocol === 'sub2api';

  const statusReply = await requestSub2Api(request, resolvedUrl, endpoints.statusPath, 'GET', context);
  const statusFailure = failedApiReply(statusReply, context, isOmniAi);
  if (statusFailure) return statusFailure;

  const statusData = dataFrom(statusReply);
  if (!statusData) return resultWithCredential(context, 'failed', '签到状态响应格式无法识别');

  const checkedIn = isXingchi ? statusData.claimed_today : statusData.checked_in;
  if (typeof checkedIn !== 'boolean') return resultWithCredential(context, 'failed', '签到状态响应格式无法识别');
  const alreadyCheckedIn = checkedIn === true;
  if (alreadyCheckedIn) return resultWithCredential(context, 'already', '今天已经签到');

  if (statusData.enabled === false || statusData.can_checkin === false
    || (typeof statusData.reward === 'number' && statusData.reward <= 0)) {
    return resultWithCredential(context, 'needs_action', '当前站点暂不允许签到');
  }

  const claimReply = await requestSub2Api(request, resolvedUrl, endpoints.claimPath, 'POST', context);
  const claimFailure = failedApiReply(claimReply, context, isOmniAi);
  if (claimFailure) return claimFailure;

  const claimData = dataFrom(claimReply);
  if (!claimData || claimData.success === false) return resultWithCredential(context, 'failed', '签到结果响应格式无法识别');

  const claimAmount = isOmniAi && typeof claimData.amount === 'string' && /^\d+(?:\.\d+)?$/.test(claimData.amount)
    ? Number(claimData.amount)
    : claimData.amount;
  const claimConfirmed = isXingchi
    ? isRecord(claimData.status) && claimData.status.claimed_today === true
    : isOmniAi
      ? typeof claimAmount === 'number' && Number.isFinite(claimAmount) && claimAmount >= 0 && claimData.checked_in !== false
      : claimData.checked_in === true;
  if (!claimConfirmed) return resultWithCredential(context, 'failed', '站点未确认签到完成，请刷新网站核实');

  if (isOmniAi) {
    const confirmed = await requestSub2Api(request, resolvedUrl, endpoints.statusPath, 'GET', context);
    const confirmationFailure = failedApiReply(confirmed, context, false);
    if (confirmationFailure) return confirmationFailure;
    if (dataFrom(confirmed)?.checked_in !== true) {
      return resultWithCredential(context, 'failed', 'OmniAI 未确认今日签到完成，请稍后重试');
    }
  }

  return resultWithCredential(context, 'success', amountMessage({ ...claimData, amount: claimAmount }, '签到成功，奖励'));
}

function jarvisFailure(reply: ApiReply, context: RunContext): CheckinResult | null {
  if (!reply.response) return resultWithCredential(context, 'failed', '无法连接贾维斯福利服务，请稍后重试');
  if (reply.response.status === 401) return resultWithCredential(context, 'needs_auth', '贾维斯登录已过期，请更新凭据');
  if (reply.response.status === 403 || reply.response.status === 429 || isCaptchaReply(reply)) {
    return resultWithCredential(context, 'needs_action', '贾维斯福利服务要求验证或当前账号不可签到，请打开福利页面处理');
  }
  if (reply.response.status === 404 || reply.response.status === 405) {
    return resultWithCredential(context, 'needs_action', '贾维斯福利签到接口不存在，请检查网站地址与福利协议');
  }
  if (!reply.response.ok || !reply.isJson || !isRecord(reply.body)) {
    return resultWithCredential(context, 'failed', '贾维斯福利服务未返回有效的签到响应');
  }
  if (Object.hasOwn(reply.body, 'error') || reply.body.success === false) {
    return resultWithCredential(context, 'needs_action', '贾维斯福利服务拒绝了签到请求，请打开福利页面核实');
  }
  return null;
}

async function executeJarvis(authenticate: Authenticate, request: Requester, base: string): Promise<CheckinResult> {
  const auth = await authenticate(createSub2ApiContext, base);
  if (!auth.ok) return auth.result;
  const context = auth.context;
  const status = await requestSub2Api(request, base, '/perks/api/status', 'GET', context);
  const statusFailure = jarvisFailure(status, context);
  if (statusFailure) return statusFailure;
  const state = status.body as Record<string, unknown>;
  if (isRecord(state.user) && state.user.banned === true) {
    return resultWithCredential(context, 'needs_action', '贾维斯账号已停用，请打开网站核实');
  }
  if (!isRecord(state.checkin) || typeof state.checkin.done !== 'boolean') {
    return resultWithCredential(context, 'failed', '贾维斯福利签到状态格式无法识别');
  }
  if (state.checkin.done) return resultWithCredential(context, 'already', '贾维斯今天已经签到');

  const claim = await requestSub2Api(request, base, '/perks/api/checkin', 'POST', context);
  const claimFailure = jarvisFailure(claim, context);
  if (claimFailure && claim.response?.status !== 409) return claimFailure;

  const confirmed = await requestSub2Api(request, base, '/perks/api/status', 'GET', context);
  const confirmationFailure = jarvisFailure(confirmed, context);
  if (confirmationFailure) return confirmationFailure;
  if (!isRecord(confirmed.body) || !isRecord(confirmed.body.checkin) || confirmed.body.checkin.done !== true) {
    return resultWithCredential(context, 'failed', '贾维斯未确认今日签到完成，请打开福利页面核实');
  }
  if (claim.response?.status === 409) return resultWithCredential(context, 'already', '贾维斯今天已经签到');
  const result = claim.body as Record<string, unknown>;
  if (result.capped === true && result.amount === 0) {
    return resultWithCredential(context, 'success', '贾维斯签到已确认，今日额度已封顶，连续签到已记录');
  }
  if (typeof result.amount !== 'number' || !Number.isFinite(result.amount) || result.amount < 0) {
    return resultWithCredential(context, 'success', '贾维斯已确认今日签到完成');
  }
  return resultWithCredential(context, 'success', `贾维斯签到成功，奖励 $${result.amount}`);
}

export async function queryBalance(site: SiteRow, credential: Credential, request: Requester = fetch): Promise<BalanceResult> {
  return createCheckinSession(request).queryBalance(site, credential);
}

async function queryBalanceInSession(site: SiteRow, request: Requester, authenticate: Authenticate): Promise<BalanceResult> {
  let base: string;
  let protocol: string;
  try {
    const config = site.checkin_config ? checkinConfigSchema.parse(JSON.parse(site.checkin_config)) : undefined;
    const resolved = resolveSite(site.url, site.mode, config);
    if (resolved.adapter !== site.adapter || site.mode === 'bookmark') throw new Error('Unsupported balance configuration');
    base = resolved.url;
    protocol = config?.protocol ?? (site.adapter === 'sub2api' ? 'sub2api' : site.adapter);
  } catch {
    return { status: 'needs_action', message: '此网站尚未配置支持的余额协议' };
  }
  if (['sub2api', 'omniai', 'casa', 'jarvis'].includes(protocol)) {
    const auth = await authenticate(createSub2ApiContext, base);
    if (!auth.ok) return { ...auth.result, message: auth.result.message.replace(/签到/g, '余额查询') };
    const context = auth.context;
    const reply = await requestSub2Api(request, base, '/api/v1/auth/me', 'GET', context);
    const failure = failedApiReply(reply, context, false);
    if (failure) return { status: failure.status === 'already' || failure.status === 'success' ? 'failed' : failure.status, message: failure.message.replace(/签到/g, '余额查询'), credential: context.persistedCredential ?? context.credential };
    const data = dataFrom(reply);
    if (!data || typeof data.balance !== 'number' || !Number.isFinite(data.balance)) {
      return { status: 'failed', message: '余额接口未返回有效金额，请打开网站核实', credential: context.persistedCredential ?? context.credential };
    }
    return { status: 'success', message: '余额已更新', value: data.balance, currency: 'USD', credential: context.persistedCredential ?? context.credential };
  }
  if (protocol === 'newapi') {
    const auth = await authenticate(createNewApiContext, base);
    if (!auth.ok) return { ...auth.result, message: auth.result.message.replace(/签到/g, '余额查询') };
    const context = auth.context;
    const savedCredential = context.persistedCredential ? { credential: context.persistedCredential } : {};
    const reply = await fetchJson(request, `${base}/api/user/self`, { method: 'GET', headers: newApiHeaders(context.credential) });
    if (!reply.response) return { status: 'failed', message: '无法连接余额查询服务，请稍后重试', ...savedCredential };
    if (reply.response.status === 401) return { status: 'needs_auth', message: '登录已过期，请更新凭据', ...savedCredential };
    if (reply.response.status === 403 || reply.response.status === 429 || isCaptchaReply(reply)) {
      return { status: 'needs_action', message: '网站要求验证或用户 ID，请打开网站核实', ...savedCredential };
    }
    if (!reply.response.ok || !isRecord(reply.body) || reply.body.success !== true || !isRecord(reply.body.data)
      || typeof reply.body.data.quota !== 'number' || !Number.isFinite(reply.body.data.quota)) {
      return { status: 'failed', message: '余额接口未返回有效额度，请检查所选协议', ...savedCredential };
    }
    const metadata = await fetchJson(request, base + '/api/status', { method: 'GET', headers: { Accept: 'application/json' } });
    const usdValue = newApiQuotaInUsd(metadata, reply.body.data.quota);
    return usdValue === null
      ? { status: 'success', message: '可用额度已更新', value: reply.body.data.quota, currency: 'quota', ...savedCredential }
      : { status: 'success', message: '可用额度已更新', value: usdValue, currency: 'USD', ...savedCredential };
  }
  return { status: 'needs_action', message: '此网站的授权方式暂不支持余额查询' };
}

function valueAtPath(body: unknown, path: string): unknown {
  let value = body;
  for (const key of path.split('.')) {
    if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

async function executeHttpCheckin(
  credential: Credential,
  request: Requester,
  base: string,
  config: CheckinConfig,
  authenticate: Authenticate,
): Promise<CheckinResult> {
  const isNewApi = config.protocol === 'newapi';
  let context: RunContext;
  if (isNewApi) {
    const auth = await authenticate(createNewApiContext, base);
    if (!auth.ok) return auth.result;
    context = auth.context;
  } else {
    if (!['bearer', 'cookie'].includes(credential.kind) || !credential.value) {
      return { status: 'needs_auth', message: '请保存网站的访问令牌或登录 Cookie' };
    }
    context = { credential, refreshed: false };
  }
  const headers = newApiHeaders(context.credential);
  const finish = (status: CheckinResult['status'], message: string): CheckinResult => ({
    status,
    message,
    ...(context.persistedCredential ? { credential: context.persistedCredential } : {}),
  });

  const path = isNewApi ? '/api/user/checkin' : config.path!;
  const method = isNewApi ? 'POST' : config.method!;
  const body = method === 'POST' && config.body ? config.body : undefined;
  if (body) headers.set('Content-Type', 'application/json');
  const reply = await fetchJson(request, resolveCheckinPath(base, path), { method, headers, body });

  if (!reply.response) return finish('failed', '无法连接签到服务，请稍后重试');
  if (reply.response.status === 401) return finish('needs_auth', '登录已过期，请更新凭据');
  if (isCaptchaReply(reply) || reply.response.status === 403 || reply.response.status === 429) {
    return finish('needs_action', '站点要求验证或当前账号没有签到权限，请打开网站处理');
  }
  if (isNewApi && isRecord(reply.body)) {
    const message = reply.body.message;
    const already = hasDuplicateReason(reply) || (typeof message === 'string'
      && /^(?:今天已经签到|今日已签到|今天已签到|今日已完成签到|already checked in|already claimed)[！!。.]?$/i.test(message));
    if (already && (reply.response.ok || reply.response.status === 409)) {
      return finish('already', '今天已经签到');
    }
  }
  if (!reply.response.ok) return finish('failed', `签到接口返回 HTTP ${reply.response.status}，请检查接口配置`);
  if (!reply.isJson) return finish('failed', '签到接口未返回 JSON，请检查接口路径');

  const successPath = isNewApi ? 'success' : config.successPath!;
  const successValue = isNewApi ? true : config.successValue;
  if (valueAtPath(reply.body, successPath) !== successValue) {
    return finish('failed', '站点未确认签到完成，请检查成功判断配置或打开网站核实');
  }
  return finish('success', '站点已确认签到成功');
}

async function executeAgentRouter(
  credential: Credential,
  request: Requester,
  base: string,
): Promise<CheckinResult> {
  if (credential.kind !== 'password' || !credential.username || !credential.password) {
    return {
      status: 'needs_action',
      message: 'AgentRouter 需要账号密码重新登录，Cookie 凭据无法确认签到奖励',
    };
  }

  const reply = await fetchJson(request, `${base}/api/user/login?turnstile=`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: credential.username, password: credential.password }),
  });

  if (!reply.response) return { status: 'failed', message: '无法连接 AgentRouter，请稍后重试', credential };
  if (isCaptchaReply(reply) || reply.response.status === 403 || reply.response.status === 429) {
    return { status: 'needs_action', message: 'AgentRouter 要求完成验证，请在网站中重新登录', credential };
  }
  if (reply.response.status === 401) {
    return { status: 'needs_auth', message: 'AgentRouter 登录凭据无效', credential };
  }
  if (!reply.isJson || !reply.response.ok || !isRecord(reply.body)) {
    return { status: 'failed', message: 'AgentRouter 返回了无法识别的登录响应', credential };
  }
  if (reply.body.success !== true) {
    if (isInvalidCredentialMessage(reply.body.message)) {
      return { status: 'needs_auth', message: 'AgentRouter 账号或密码不正确', credential };
    }
    return { status: 'failed', message: 'AgentRouter 登录未成功，请稍后重试', credential };
  }
  if (!isRecord(reply.body.data)) {
    return { status: 'failed', message: 'AgentRouter 登录响应无法识别，请打开网站确认', credential };
  }
  if (reply.body.data.checked_in !== true) {
    return { status: 'needs_action', message: '登录已完成，但 AgentRouter 未确认签到奖励到账', credential };
  }

  return { status: 'success', message: 'AgentRouter 已确认登录签到奖励到账', credential };
}

export async function executeAdapter(
  site: SiteRow,
  credential: Credential,
  request: Requester = fetch,
): Promise<CheckinResult> {
  return createCheckinSession(request).executeAdapter(site, credential);
}

async function executeInSession(
  site: SiteRow,
  credential: Credential,
  request: Requester,
  authenticate: Authenticate,
): Promise<CheckinResult> {
  let resolved: { url: string; adapter: string };
  let config: CheckinConfig | undefined;
  try {
    config = site.checkin_config ? checkinConfigSchema.parse(JSON.parse(site.checkin_config)) : undefined;
    resolved = resolveSite(site.url, site.mode, config);
  } catch {
    return { status: 'needs_action', message: '站点地址或签到方式不在支持范围内' };
  }

  if (resolved.adapter !== site.adapter) {
    return { status: 'needs_action', message: '站点适配配置无效，请重新检查站点设置' };
  }

  if (site.mode !== 'checkin' && site.mode !== 'login') {
    return { status: 'needs_action', message: '此网站只查询余额或保存网址，不执行签到' };
  }

  if (config?.protocol === 'jarvis' || (resolved.url === 'https://jarvisai.to' && config?.protocol === 'sub2api')) {
    return executeJarvis(authenticate, request, resolved.url);
  }

  if (site.adapter === 'agentrouter') {
    return executeAgentRouter(credential, request, resolved.url);
  }
  if (site.adapter === 'sub2api') {
    const protocol = resolved.url === 'https://xingchiapi.com' ? 'sub2api'
      : resolved.url === 'https://sub.omniai.cc' ? 'omniai' : 'casa';
    return executeSub2Api(authenticate, request, resolved.url, protocol);
  }
  if (site.adapter === 'http' && config) {
    if (['sub2api', 'omniai', 'casa'].includes(config.protocol)) {
      return executeSub2Api(authenticate, request, resolved.url, config.protocol);
    }
    return executeHttpCheckin(credential, request, resolved.url, config, authenticate);
  }
  return { status: 'needs_action', message: '该站点尚未配置签到适配器' };
}
