import { resolveSite } from './sites';
import type { CheckinResult, Credential, Requester, SiteRow } from './types';

const REQUEST_TIMEOUT_MS = 12_000;

interface ApiReply {
  response: Response | null;
  body: unknown;
  isJson: boolean;
}

interface RunContext {
  credential: Credential;
  refreshed: boolean;
}

interface EndpointSet {
  statusPath: string;
  claimPath: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function adapterEndpoints(origin: string): EndpointSet {
  if (origin === 'https://xingchiapi.com') {
    return {
      statusPath: '/api/v1/user/checkin',
      claimPath: '/api/v1/user/checkin',
    };
  }

  if (origin === 'https://sub.omniai.cc') {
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
  return { status, message, credential: context.credential };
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
  credential: Credential,
  request: Requester,
  resolvedUrl: string,
): Promise<CheckinResult> {
  if (credential.kind !== 'bearer' || !credential.value) {
    return { status: 'needs_auth', message: '请保存网站的 Bearer 凭据以执行签到' };
  }

  const endpoints = adapterEndpoints(resolvedUrl);
  const context: RunContext = { credential, refreshed: false };
  const isOmniAi = resolvedUrl === 'https://sub.omniai.cc';
  const isXingchi = resolvedUrl === 'https://xingchiapi.com';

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

  const claimConfirmed = isXingchi
    ? isRecord(claimData.status) && claimData.status.claimed_today === true
    : isOmniAi
      ? typeof claimData.amount === 'number' && Number.isFinite(claimData.amount) && claimData.checked_in !== false
      : claimData.checked_in === true;
  if (!claimConfirmed) return resultWithCredential(context, 'failed', '站点未确认签到完成，请刷新网站核实');

  return resultWithCredential(context, 'success', amountMessage(claimData, '签到成功，奖励'));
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
  if (reply.body.success !== true || !isRecord(reply.body.data)) {
    return { status: 'failed', message: 'AgentRouter 登录未成功，请检查账号密码', credential };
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
  let resolved: { url: string; adapter: string };
  try {
    resolved = resolveSite(site.url, site.mode);
  } catch {
    return { status: 'needs_action', message: '站点地址或签到方式不在支持范围内' };
  }

  if (resolved.adapter !== site.adapter) {
    return { status: 'needs_action', message: '站点适配配置无效，请重新检查站点设置' };
  }

  if (site.adapter === 'agentrouter') {
    return executeAgentRouter(credential, request, resolved.url);
  }
  if (site.adapter === 'sub2api') {
    return executeSub2Api(credential, request, resolved.url);
  }
  return { status: 'needs_action', message: '该站点尚未配置签到适配器' };
}
