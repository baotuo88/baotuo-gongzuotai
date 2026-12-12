import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LlmService } from '../textgen/types'
import fetchBackendModels from './fetchModels'

afterEach(() => vi.unstubAllGlobals())

describe('fetchBackendModels', () => {
  it('fetches, normalizes and deduplicates an OpenAI-compatible model list', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      data: [{ id: ' model-a ' }, { id: 'model-a' }, { id: '' }, null, { name: 'missing-id' }, { id: 'model-b' }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const result = await fetchBackendModels({ kind: 'llm-text', baseUrl: 'https://models.example/v1/', apiKey: 'test-key' })
    expect(result).toEqual({ ok: true, models: ['model-a', 'model-b'] })
    expect(fetch).toHaveBeenCalledWith('https://models.example/v1/models', expect.objectContaining({
      headers: { authorization: 'Bearer test-key' },
    }))
  })

  it.each([
    [401, /API Key/], [403, /账户权限/], [404, /API 前缀/], [429, /额度/], [503, /服务商状态/], [400, /接口配置/],
  ])('provides actionable guidance for HTTP %i', async (status, guidance) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status })))
    const result = await fetchBackendModels({ kind: 'llm-image', baseUrl: 'https://models.example/v1' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain(`HTTP ${status}`)
    expect(result.message).toMatch(guidance)
  })

  it('does not echo upstream response bodies that could contain sensitive information', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('secret diagnostic payload', { status: 500 })))
    const result = await fetchBackendModels({ kind: 'llm-text', baseUrl: 'https://models.example/v1' })
    expect(result.message).not.toContain('secret diagnostic payload')
    expect(result.message).toContain('稍后重试')
  })

  it('explains invalid OpenAI-compatible response shapes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ models: [{ id: 'model-a' }] }), { status: 200 })))
    const result = await fetchBackendModels({ kind: 'llm-text', baseUrl: 'https://models.example/v1' })
    expect(result).toMatchObject({ ok: false, models: [] })
    expect(result.message).toMatch(/data 数组/)
  })

  it('explains network errors without exposing request credentials', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('socket failed: test-secret') }))
    const result = await fetchBackendModels({ kind: 'llm-text', baseUrl: 'http://localhost:1234/v1', apiKey: 'test-secret' })
    expect(result.message).toMatch(/Docker 部署.*localhost/)
    expect(result.message).not.toContain('test-secret')
  })

  it('reports timeout and empty model lists', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('deadline', 'TimeoutError') }))
    const timeout = await fetchBackendModels({ kind: 'llm-text', baseUrl: 'https://models.example/v1' })
    expect(timeout.message).toMatch(/超时.*10 秒/)

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [] }), { status: 200 })))
    const empty = await fetchBackendModels({ kind: 'llm-image', baseUrl: 'https://models.example/v1' })
    expect(empty).toMatchObject({ ok: false, message: '接口未返回任何模型' })
  })

  it('keeps configured provider discovery working', async () => {
    const llm = { listModels: vi.fn(async () => [{ id: 'one' }, { id: 'two' }]) } as unknown as LlmService
    const result = await fetchBackendModels({ kind: 'llm-text', provider: 'provider-a' }, llm)
    expect(result).toEqual({ ok: true, models: ['one', 'two'] })
    expect(llm.listModels).toHaveBeenCalledWith('provider-a')
  })
})
