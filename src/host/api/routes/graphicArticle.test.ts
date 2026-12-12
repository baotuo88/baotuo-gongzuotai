import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerGraphicRoutes } from './graphic'
import type { ApiDeps, RegisterRoute } from './shared'

const backend = { id: 'synthetic-backend', kind: 'llm-text', text: { baseUrl: 'https://example.invalid/v1', apiKey: 'server-only-secret', model: 'synthetic-model' } }
const makeFixture = () => {
  const routes = new Map<string, Parameters<RegisterRoute>[2]>()
  const presets: Array<{ id: string; name: string; style: 'clear' | 'warm' | 'lively'; styleInstruction: string; createdAt: string; updatedAt: string }> = []
  const deps = {
    settings: {
      listBackendsWithSecrets: vi.fn(() => [backend]),
      listArticleStylePresets: vi.fn(() => presets),
      saveArticleStylePreset: vi.fn((input: { id?: string; name: string; style: 'clear' | 'warm' | 'lively'; styleInstruction: string }) => {
        const existing = input.id ? presets.find((preset) => preset.id === input.id) : undefined
        if (input.id && !existing) return null
        const now = new Date().toISOString()
        const saved = { ...input, id: existing?.id ?? 'preset-1', createdAt: existing?.createdAt ?? now, updatedAt: now }
        const index = presets.findIndex((preset) => preset.id === saved.id)
        if (index < 0) presets.push(saved)
        else presets[index] = saved
        return saved
      }),
      deleteArticleStylePreset: vi.fn((id: string) => {
        const index = presets.findIndex((preset) => preset.id === id)
        if (index < 0) return false
        presets.splice(index, 1)
        return true
      }),
    },
    graphicSessions: { get: vi.fn(() => ({ topic: valid.topic, sourceText: valid.sourceText, articleWorkflowJson: JSON.stringify({ stage: 0, drafts: Array(9).fill(''), approved: Array(9).fill(false), stale: Array(9).fill(false), style: 'clear', styleInstruction: '', sources: [{ id: 'reference-1', title: '虚构公开报告', url: 'https://example.invalid/report', excerpt: '公开口径说明' }] }) })), save: vi.fn(), clear: vi.fn() },
    assets: {}, exports: {},
  } as unknown as ApiDeps
  registerGraphicRoutes(deps, (path, _methods, handler) => routes.set(path, handler))
  const callRoute = (path: string, method: string, payload?: unknown) => routes.get(path)!(new Request(`https://host.example${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  }))
  return {
    deps,
    call: (payload: unknown) => callRoute('/api/paipiange.graphic.article-stage', 'POST', payload),
    callStyles: (method: string, payload?: unknown) => callRoute('/api/paipiange.graphic.article-styles', method, payload),
  }
}
const valid = { stage: 0, topic: '合成主题', sourceText: '合成素材', previousDrafts: [], backendId: backend.id, style: 'clear' }

afterEach(() => vi.unstubAllGlobals())

describe('graphic article generation route', () => {
  it('uses saved server-side credentials and never returns them to the client', async () => {
    const { call } = makeFixture()
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body))
      expect(request.model).toBe('synthetic-model')
      expect(request.messages[1].content).toContain('合成素材')
      expect(request.messages[1].content).toContain('公开口径说明')
      expect(request.messages[0].content).toContain('【来源 1】')
      return Response.json({ choices: [{ message: { content: '阶段稿' }, finish_reason: 'stop' }] })
    }))
    const response = await call(valid)
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result).toEqual({ text: '阶段稿' })
    expect(JSON.stringify(result)).not.toContain('server-only-secret')
  })

  it('rejects browser-supplied API credentials and invalid saved backends', async () => {
    const { deps, call } = makeFixture()
    expect((await call({ ...valid, apiKey: 'must-not-be-forwarded' })).status).toBe(400)
    expect(deps.settings.listBackendsWithSecrets).not.toHaveBeenCalled()
    vi.stubGlobal('fetch', vi.fn())
    const invalid = await call({ ...valid, backendId: 'not-saved' })
    expect(invalid.status).toBe(404)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('enforces saved human approval before a later stage can run', async () => {
    const { call } = makeFixture()
    vi.stubGlobal('fetch', vi.fn())
    const response = await call({ ...valid, stage: 1, previousDrafts: ['unconfirmed stage zero'] })
    expect(response.status).toBe(409)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('does not expose upstream error bodies', async () => {
    const { call } = makeFixture()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('server-only-secret and provider diagnostics', { status: 401 })))
    const response = await call(valid)
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain('server-only-secret')
  })

  it('supports authenticated-client style preset CRUD with bounded values', async () => {
    const { deps, callStyles } = makeFixture()
    const createdResponse = await callStyles('POST', { name: '  品牌叙事 ', style: 'warm', styleInstruction: '多用真实场景。' })
    expect(createdResponse.status).toBe(200)
    const created = await createdResponse.json()
    expect(created.preset).toMatchObject({ name: '品牌叙事', style: 'warm', styleInstruction: '多用真实场景。' })
    expect((await callStyles('GET')).status).toBe(200)

    const updatedResponse = await callStyles('PUT', { id: created.preset.id, name: '专业科普', style: 'clear', styleInstruction: '解释术语。' })
    expect(updatedResponse.status).toBe(200)
    expect((await updatedResponse.json()).preset).toMatchObject({ id: created.preset.id, name: '专业科普' })

    expect((await callStyles('POST', { name: 'x', style: 'unknown', styleInstruction: '' })).status).toBe(400)
    expect((await callStyles('POST', { name: 'x', style: 'clear', styleInstruction: 'x'.repeat(4001) })).status).toBe(400)
    expect((await callStyles('PUT', { id: 'missing', name: 'x', style: 'clear', styleInstruction: '' })).status).toBe(404)
    expect((await callStyles('DELETE', { id: created.preset.id })).status).toBe(200)
    expect((await callStyles('DELETE', { id: created.preset.id })).status).toBe(404)
    expect(deps.settings.listArticleStylePresets).toHaveBeenCalled()
  })

  it('enforces the style preset count limit before writing another preset', async () => {
    const { deps, callStyles } = makeFixture()
    vi.mocked(deps.settings.listArticleStylePresets).mockReturnValue(Array.from({ length: 20 }, (_, index) => ({
      id: `preset-${index}`,
      name: `预设 ${index}`,
      style: 'clear',
      styleInstruction: '',
      createdAt: '',
      updatedAt: '',
    })))
    const response = await callStyles('POST', { name: '第二十一个', style: 'clear', styleInstruction: '' })
    expect(response.status).toBe(409)
    expect(deps.settings.saveArticleStylePreset).not.toHaveBeenCalled()
  })
})
