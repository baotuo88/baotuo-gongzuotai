import { afterEach, describe, expect, it, vi } from 'vitest'
import testBackendConnection from './connectionTest'

afterEach(() => vi.unstubAllGlobals())

describe('Muse2API image connection probe', () => {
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
