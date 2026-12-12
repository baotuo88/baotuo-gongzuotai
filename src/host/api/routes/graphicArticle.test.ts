import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerGraphicRoutes } from './graphic'
import type { ApiDeps, RegisterRoute } from './shared'

const backend = { id: 'synthetic-backend', kind: 'llm-text', text: { baseUrl: 'https://example.invalid/v1', apiKey: 'server-only-secret', model: 'synthetic-model' } }
const makeFixture = () => {
  const routes = new Map<string, Parameters<RegisterRoute>[2]>()
  const deps = {
    settings: { listBackendsWithSecrets: vi.fn(() => [backend]) },
    graphicSessions: { get: vi.fn(() => ({ topic: valid.topic, sourceText: valid.sourceText, articleWorkflowJson: JSON.stringify({ stage: 0, drafts: Array(9).fill(''), approved: Array(9).fill(false), stale: Array(9).fill(false), style: 'clear', styleInstruction: '' }) })), save: vi.fn(), clear: vi.fn() },
    assets: {}, exports: {},
  } as unknown as ApiDeps
  registerGraphicRoutes(deps, (path, _methods, handler) => routes.set(path, handler))
  return { deps, call: (payload: unknown) => routes.get('/api/paipiange.graphic.article-stage')!(new Request('https://host.example/api/paipiange.graphic.article-stage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })) }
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
})
