import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerGraphicRoutes } from './graphic'
import type { ApiDeps, RegisterRoute } from './shared'
import { ExportService } from '../../storage/exportService'

const backend = { id: 'synthetic-backend', kind: 'llm-text', text: { baseUrl: 'https://example.invalid/v1', apiKey: 'server-only-secret', model: 'synthetic-model' } }
const makeFixture = (exportService: unknown = { exportZip: vi.fn(), resolveAbsolute: vi.fn() }) => {
  const routes = new Map<string, Parameters<RegisterRoute>[2]>()
  const presets: Array<{ id: string; name: string; style: 'clear' | 'warm' | 'lively'; styleInstruction: string; length: 'concise' | 'standard' | 'inDepth'; archetype: 'explainer' | 'analysis' | 'practical' | 'narrative' | 'report'; createdAt: string; updatedAt: string }> = []
  const deps = {
    settings: {
      listBackendsWithSecrets: vi.fn(() => [backend]),
      listArticleStylePresets: vi.fn(() => presets),
      saveArticleStylePreset: vi.fn((input: { id?: string; name: string; style: 'clear' | 'warm' | 'lively'; styleInstruction: string; length: 'concise' | 'standard' | 'inDepth'; archetype: 'explainer' | 'analysis' | 'practical' | 'narrative' | 'report' }) => {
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
    graphicSessions: { get: vi.fn(() => ({ topic: valid.topic, sourceText: valid.sourceText, articleWorkflowJson: JSON.stringify({ stage: 0, drafts: Array(9).fill(''), approved: Array(9).fill(false), stale: Array(9).fill(false), style: 'clear', styleInstruction: '', length: 'concise', archetype: 'report', sources: [{ id: 'reference-1', title: '虚构公开报告', url: 'https://example.invalid/report', excerpt: '公开口径说明' }] }) })), save: vi.fn(), clear: vi.fn() },
    assets: {}, exports: exportService,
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
    compare: (payload: unknown) => callRoute('/api/paipiange.graphic.article-style-compare', 'POST', payload),
    package: (payload = {}) => callRoute('/api/paipiange.graphic.article-package', 'POST', payload),
    session: (method: string, payload?: unknown) => callRoute('/api/paipiange.graphic.session', method, payload),
    callStyles: (method: string, payload?: unknown) => callRoute('/api/paipiange.graphic.article-styles', method, payload),
  }
}
const valid = { stage: 0, topic: '合成主题', sourceText: '合成素材', previousDrafts: [], backendId: backend.id, style: 'clear', length: 'concise', archetype: 'report' }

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
      expect(request.messages[0].content).toContain('约 800–1,200 个汉字')
      expect(request.messages[1].content).toContain('事实报道')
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

  it('compares two or three styles only from the confirmed polish stage and uses saved credentials', async () => {
    const { deps, compare } = makeFixture()
    const drafts = ['选题', '读者', '观点', '大纲', '标题', '开篇', '正文']
    const approved = Array(9).fill(false)
    approved.fill(true, 0, 7)
    vi.mocked(deps.graphicSessions.get).mockReturnValue({
      topic: valid.topic, sourceText: valid.sourceText,
      articleWorkflowJson: JSON.stringify({ stage: 7, drafts: [...drafts, '', ''], approved, stale: Array(9).fill(false), style: 'clear', styleInstruction: '', length: 'concise', archetype: 'report', sources: [] }),
    } as never)
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const request = JSON.parse(String(init.body))
      return Response.json({ choices: [{ message: { content: `候选：${request.messages[0].content.includes('温暖自然') ? 'warm' : 'clear'}` } }] })
    }))
    const payload = { ...valid, stage: 7, previousDrafts: drafts, styles: ['clear', 'warm'] }
    const response = await compare(payload)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ variants: [{ style: 'clear', text: '候选：clear' }, { style: 'warm', text: '候选：warm' }] })
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(await (await compare({ ...payload, styles: ['clear', 'clear'] })).json())).not.toContain('server-only-secret')
  })

  it('rejects style comparison when earlier stages are unconfirmed and article package before confirmation', async () => {
    const { compare, package: packageRoute, deps } = makeFixture()
    const payload = { ...valid, stage: 7, previousDrafts: Array(7).fill('not-confirmed'), styles: ['clear', 'warm'] }
    expect((await compare(payload)).status).toBe(409)
    expect((await packageRoute()).status).toBe(409)
    expect(deps.exports.exportZip).not.toHaveBeenCalled()
  })

  it('uses the session updatedAt revision to reject stale autosaves', async () => {
    const { deps, session, call, compare, package: exportPackage } = makeFixture()
    const current = { topic: valid.topic, sourceText: valid.sourceText, updatedAt: '2026-12-13T12:00:00.000Z' }
    vi.mocked(deps.graphicSessions.get).mockReturnValue(current as never)
    const payload = { sourceText: valid.sourceText, topic: valid.topic, pageCount: 4, textPick: '', imagePick: '', pagesJson: '[]', sessionId: '', articleWorkflowJson: '{}', expectedUpdatedAt: '2026-12-13T11:59:59.999Z' }
    expect((await session('PUT', payload)).status).toBe(409)
    expect((await session('PUT', { ...payload, expectedUpdatedAt: null })).status).toBe(409)
    const stale = { ...valid, expectedUpdatedAt: payload.expectedUpdatedAt }
    expect((await call(stale)).status).toBe(409)
    expect((await compare({ ...stale, stage: 7, styles: ['warm', 'clear'], previousDrafts: Array(7).fill('草稿') })).status).toBe(409)
    expect((await exportPackage(stale)).status).toBe(409)
    expect(deps.exports.exportZip).not.toHaveBeenCalled()
    expect(deps.settings.listBackendsWithSecrets).not.toHaveBeenCalled()
    expect(deps.graphicSessions.save).not.toHaveBeenCalled()
    const response = await session('PUT', { ...payload, expectedUpdatedAt: current.updatedAt })
    expect(response.status).toBe(200)
    expect(deps.graphicSessions.save).toHaveBeenCalledTimes(1)
  })

  it('exports an approved article package with markdown, safe preview and review records', async () => {
    const root = mkdtempSync(join(tmpdir(), 'paipiange-article-package-'))
    const { deps, package: packageRoute } = makeFixture(new ExportService({ root, exports: join(root, 'exports') } as never))
    const drafts = Array(9).fill('')
    drafts.fill('已确认阶段', 0, 7)
    drafts[7] = '# 已确认长文\n\n正文 <script>'
    const approved = Array(9).fill(false)
    approved.fill(true, 0, 8)
    vi.mocked(deps.graphicSessions.get).mockReturnValue({
      topic: '资料包主题', sourceText: '虚构素材', articleWorkflowJson: JSON.stringify({ stage: 8, drafts, approved, stale: Array(9).fill(false), style: 'clear', styleInstruction: '', length: 'standard', archetype: 'explainer', sources: [] }),
    } as never)
    try {
      const response = await packageRoute()
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/zip')
      const bytes = Buffer.from(await response.arrayBuffer())
      expect(bytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
      expect(bytes.includes(Buffer.from('article.md'))).toBe(true)
      expect(bytes.includes(Buffer.from('wechat-preview.html'))).toBe(true)
      expect(bytes.includes(Buffer.from('review-and-sources.json'))).toBe(true)
      expect(bytes.includes(Buffer.from('&lt;script&gt;'))).toBe(true)
    } finally { rmSync(root, { recursive: true, force: true }) }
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
    const createdResponse = await callStyles('POST', { name: '  品牌叙事 ', style: 'warm', styleInstruction: '多用真实场景。', length: 'inDepth', archetype: 'narrative' })
    expect(createdResponse.status).toBe(200)
    const created = await createdResponse.json()
    expect(created.preset).toMatchObject({ name: '品牌叙事', style: 'warm', styleInstruction: '多用真实场景。', length: 'inDepth', archetype: 'narrative' })
    expect((await callStyles('GET')).status).toBe(200)

    const updatedResponse = await callStyles('PUT', { id: created.preset.id, name: '专业科普', style: 'clear', styleInstruction: '解释术语。' })
    expect(updatedResponse.status).toBe(200)
    expect((await updatedResponse.json()).preset).toMatchObject({ id: created.preset.id, name: '专业科普' })

    expect((await callStyles('POST', { name: 'x', style: 'unknown', styleInstruction: '' })).status).toBe(400)
    expect((await callStyles('POST', { name: 'x', style: 'clear', length: 'unbounded', archetype: 'report' })).status).toBe(400)
    expect((await callStyles('POST', { name: 'x', style: 'clear', length: 'standard', archetype: 'invented' })).status).toBe(400)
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
      length: 'standard',
      archetype: 'explainer',
      createdAt: '',
      updatedAt: '',
    })))
    const response = await callStyles('POST', { name: '第二十一个', style: 'clear', styleInstruction: '' })
    expect(response.status).toBe(409)
    expect(deps.settings.saveArticleStylePreset).not.toHaveBeenCalled()
  })
})
