import { afterEach, describe, expect, it, vi } from 'vitest'
import testBackendConnection from './connectionTest'

afterEach(() => vi.unstubAllGlobals())

describe('Muse2API image connection probe', () => {
  it.each([404, 429, 503])('rejects HTTP %i from the model list', async (status) => {
    const fetchMock = vi.fn(async () => new Response(null, { status }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await testBackendConnection({
      kind: 'llm-image', llm: { baseUrl: 'https://muse.example/v1/', apiKey: '', model: 'image', protocol: 'muse2api' },
    })
    expect(fetchMock).toHaveBeenCalledWith('https://muse.example/v1/models', expect.anything())
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('HTTP ' + status) })
  })

  it('checks the model list without triggering a billable image job', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer test-key')
      return Response.json({ data: [{ id: 'muse-image' }] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await testBackendConnection({
      kind: 'llm-image',
      llm: { baseUrl: 'http://muse-service:3000/v1', apiKey: 'test-key', model: 'muse-image', protocol: 'muse2api' },
    })
    expect(result).toMatchObject({ ok: true, message: expect.stringContaining('模型「muse-image」已列出') })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('http://muse-service:3000/v1/models')
  })

  it('warns when the selected model is not exposed by the configured Muse service', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [{ id: 'other-model' }] })))
    const result = await testBackendConnection({
      kind: 'llm-image',
      llm: { baseUrl: 'http://muse-service:3000/v1', apiKey: 'test-key', model: 'missing-model', protocol: 'muse2api' },
    })
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('不在 /models 列表中') })
  })
})

describe('generic base endpoint probe', () => {
  it.each([200, 401, 403, 404, 405, 429, 500, 503])('reports HTTP %i for image and text backends', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status })))
    const config = { baseUrl: 'https://api.example/v1', model: 'demo', apiKey: '' }
    for (const kind of ['llm-image', 'llm-text']) {
      const result = await testBackendConnection({ kind, llm: config, text: config })
      expect(result).toMatchObject({ ok: [200, 404, 405].includes(status), kind, message: expect.stringContaining('HTTP ' + status) })
    }
  })
})
