const MAX_RESPONSE_BYTES = 1024 * 1024
const MAX_MODELS = 500
const MAX_MODEL_ID_LENGTH = 200

export class ModelInspectionError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'ModelInspectionError'
    this.status = status
  }
}

export function resolveModelsEndpoint(baseUrl: string) {
  if (baseUrl.length > 2048 || /[\\\u0000-\u0020\u007f]/.test(baseUrl)) {
    throw new ModelInspectionError('请填写有效的 HTTPS API 地址。', 400)
  }

  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    throw new ModelInspectionError('请填写有效的 HTTPS API 地址。', 400)
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const reservedSuffixes = ['.localhost', '.local', '.internal', '.test', '.example', '.invalid', '.home.arpa', '.onion', '.arpa']
  const labels = hostname.split('.')
  const isIpLiteral = hostname.includes(':') || /^\d+(?:\.\d+){0,3}$/.test(hostname)
  const validHostname = !isIpLiteral && labels.length >= 2 && labels.every((label) =>
    label.length >= 1 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
  ) && !reservedSuffixes.some((suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix))

  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || !validHostname) {
    throw new ModelInspectionError('仅支持公网域名的 HTTPS 地址，不能填写 IP、内网域名、端口、查询参数或片段。', 400)
  }

  if (url.pathname.length > 512 || url.pathname.includes('%') || url.pathname.includes('\\') || url.pathname.includes('//')) {
    throw new ModelInspectionError('API 地址路径无效，请填写服务根地址或 /v1 等 API 前缀。', 400)
  }
  const pathSegments = url.pathname.split('/').filter(Boolean)
  if (pathSegments.some((segment) => segment === '.' || segment === '..' || !/^[a-zA-Z0-9._~-]+$/.test(segment))) {
    throw new ModelInspectionError('API 地址路径无效，请填写服务根地址或 /v1 等 API 前缀。', 400)
  }

  const prefix = url.pathname.replace(/\/+$/, '')
  return `${url.origin}${prefix}/models`
}

async function readLimitedText(response: Response) {
  const declaredLength = Number(response.headers.get('Content-Length'))
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
    throw new ModelInspectionError('上游返回内容过大，已停止读取。', 502)
  }

  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new ModelInspectionError('上游返回内容过大，已停止读取。', 502)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

export async function inspectUpstreamModels(baseUrl: string, apiKey: string, fetcher: typeof fetch = fetch) {
  const endpoint = resolveModelsEndpoint(baseUrl)
  if (!apiKey.length || apiKey.length > 4096 || /[\r\n\u0000]/.test(apiKey)) {
    throw new ModelInspectionError('API Key 格式无效。', 400)
  }

  let response: Response
  try {
    response = await fetcher(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    })
  } catch {
    throw new ModelInspectionError('无法连接上游，请检查地址、网络或 HTTPS 证书。', 502)
  }

  if (!response.ok) {
    const message = response.status === 401 || response.status === 403
      ? '上游拒绝了 API Key 或该密钥没有查看模型列表的权限。'
      : response.status === 404
        ? '未找到模型列表接口，请确认地址包含正确的 API 前缀。'
        : response.status === 429
          ? '上游请求过于频繁，请稍后重试。'
          : '上游暂时无法提供模型列表。'
    throw new ModelInspectionError(message, 502)
  }

  const text = await readLimitedText(response)
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new ModelInspectionError('上游响应不是有效的 JSON 模型列表。', 502)
  }

  if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data) || payload.data.length > MAX_MODELS) {
    throw new ModelInspectionError('上游响应格式不受支持，预期为 OpenAI 兼容的 data[].id 模型列表。', 502)
  }
  const models: { id: string }[] = []
  const seen = new Set<string>()
  for (const item of payload.data) {
    if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string' || !item.id.length || item.id.length > MAX_MODEL_ID_LENGTH) {
      throw new ModelInspectionError('上游响应中包含无效的模型 ID。', 502)
    }
    if (!seen.has(item.id)) {
      seen.add(item.id)
      models.push({ id: item.id })
    }
  }
  return models
}
