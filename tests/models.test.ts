import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspectUpstreamModels, ModelInspectionError, resolveModelsEndpoint } from '../src/worker/models.ts'

test('model endpoint accepts public HTTPS origins and explicit API path prefixes', () => {
  assert.equal(resolveModelsEndpoint('https://api.provider.com/v1/'), 'https://api.provider.com/v1/models')
  assert.equal(resolveModelsEndpoint('https://api.provider.com'), 'https://api.provider.com/models')
  for (const url of [
    'http://api.provider.com/v1',
    'https://127.0.0.1/v1',
    'https://2130706433/v1',
    'https://[::1]/v1',
    'https://metadata.google.internal/v1',
    'https://api.provider.com:8443/v1',
    'https://user:pass@api.provider.com/v1',
    'https://api.provider.com/v1?token=secret',
    'https://api.provider.com/v1#fragment',
    'https://api.provider.com/v1/private%2fpath',
  ]) assert.throws(() => resolveModelsEndpoint(url), ModelInspectionError, url)
})

test('model inspection makes a bounded bearer request and returns only unique model IDs', async () => {
  let requestedUrl = ''
  let requestInit: RequestInit | undefined
  const models = await inspectUpstreamModels('https://api.provider.com/v1', 'private-api-key', async (input, init) => {
    requestedUrl = String(input)
    requestInit = init
    return Response.json({ object: 'list', data: [{ id: 'model-a', object: 'model' }, { id: 'model-a' }, { id: 'model-b' }] })
  })
  assert.equal(requestedUrl, 'https://api.provider.com/v1/models')
  assert.equal(requestInit?.method, 'GET')
  assert.equal(requestInit?.redirect, 'error')
  assert.equal(requestInit?.cache, 'no-store')
  assert.deepEqual(new Headers(requestInit?.headers).get('Accept'), 'application/json')
  assert.equal(new Headers(requestInit?.headers).get('Authorization'), 'Bearer private-api-key')
  assert.deepEqual(models, [{ id: 'model-a' }, { id: 'model-b' }])
  assert.ok(!JSON.stringify(models).includes('private-api-key'))
})

test('model inspection maps upstream auth errors without forwarding its response body', async () => {
  await assert.rejects(
    inspectUpstreamModels('https://api.provider.com/v1', 'private-api-key', async () => new Response('secret upstream diagnostics', { status: 401 })),
    (error: unknown) => error instanceof ModelInspectionError && error.status === 502 && /拒绝了 API Key/.test(error.message) && !error.message.includes('secret upstream diagnostics'),
  )
})

test('model inspection rejects oversized and malformed upstream responses', async () => {
  await assert.rejects(
    inspectUpstreamModels('https://api.provider.com/v1', 'key', async () => new Response('x'.repeat(1024 * 1024 + 1))),
    (error: unknown) => error instanceof ModelInspectionError && /内容过大/.test(error.message),
  )
  await assert.rejects(
    inspectUpstreamModels('https://api.provider.com/v1', 'key', async () => Response.json({ data: [{ id: '' }] })),
    (error: unknown) => error instanceof ModelInspectionError && /无效的模型 ID/.test(error.message),
  )
})
