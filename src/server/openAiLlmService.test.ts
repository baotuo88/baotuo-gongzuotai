import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Backend } from '../host/imagegen/types'
import { OpenAiLlmService } from './openAiLlmService'

const backend: Backend = {
  id: 'text-main',
  name: '示例文本服务',
  kind: 'llm-text',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  text: { baseUrl: 'https://models.example/v1/', apiKey: 'test-secret-never-real', model: 'model-a' },
}

afterEach(() => vi.unstubAllGlobals())

describe('OpenAiLlmService', () => {
  it('lists only configured standalone text providers', async () => {
    const service = new OpenAiLlmService(() => [backend, { id: 'empty', name: '空', kind: 'llm-text', text: { model: '' }, createdAt: '', updatedAt: '' }])
    expect(service.listProviders()).toEqual([{ id: 'text-main', provider: 'text-main', name: '示例文本服务' }])
    expect(await service.listModels('text-main')).toEqual([{ id: 'model-a' }])
  })

  it('sends credentials only to the server-side provider and folds SSE text deltas', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(String(_url)).toBe('https://models.example/v1/chat/completions')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-secret-never-real')
      expect(JSON.parse(String(init?.body)).model).toBe('model-b')
      return new Response('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\ndata: {"choices":[{"delta":{"content":" world"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\ndata: [DONE]\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const service = new OpenAiLlmService(() => [backend])
    const call = await service.prepareCall({ provider: 'text-main', model: 'model-b', system: 'system', messages: [{ role: 'user', content: 'prompt' }] })
    const chunks = []
    for await (const chunk of call.stream()) chunks.push(chunk)
    expect(chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text).join('')).toBe('Hello world')
    expect(chunks.find((chunk) => chunk.type === 'usage')).toEqual({ type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } })
  })

  it('fails with a setup instruction when no API backend is configured', async () => {
    const service = new OpenAiLlmService(() => [])
    await expect(service.prepareCall({ provider: 'missing', model: 'x', messages: [] })).rejects.toThrow('设置中心')
  })
})
