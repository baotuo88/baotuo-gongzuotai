import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Muse2ApiImageProvider } from './Muse2ApiImageProvider'

const mocks = vi.hoisted(() => ({ delay: vi.fn() }))
vi.mock('node:timers/promises', () => ({ setTimeout: mocks.delay }))

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=', 'base64')
const image = `data:image/png;base64,${png.toString('base64')}`
const config = { baseUrl: 'http://muse-service:3000/v1', apiKey: 'synthetic-key', model: 'muse-image', protocol: 'muse2api' as const }
const provider = () => new Muse2ApiImageProvider(config)
const originalFetch = globalThis.fetch

beforeEach(() => {
  vi.clearAllMocks()
  mocks.delay.mockResolvedValue(undefined)
})
afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('Muse2ApiImageProvider', () => {
  it('submits asynchronous image tasks and polls the task endpoint', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ task_id: 'task-1', status: 'pending' }))
      .mockResolvedValueOnce(Response.json({ task_id: 'task-1', status: 'completed', data: [{ b64_json: png.toString('base64') }] }))
    globalThis.fetch = fetchMock

    await expect(provider().generate({ prompt: 'a quiet landscape', width: 1024, height: 768 })).resolves.toEqual([{ data: png, mimeType: 'image/png' }])
    expect(fetchMock.mock.calls[0][0]).toBe('http://muse-service:3000/v1/images/generations')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toMatchObject({ model: 'muse-image', prompt: 'a quiet landscape', size: '1024x768', n: 1, async: true })
    expect(fetchMock.mock.calls[1][0]).toBe('http://muse-service:3000/v1/images/tasks/task-1')
    expect(mocks.delay).toHaveBeenCalledWith(1500, undefined, expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  it('downloads media only from the configured service and validates image bytes', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ task_id: 'task-2', status: 'pending' }))
      .mockResolvedValueOnce(Response.json({ status: 'completed', data: [{ url: '/v1/media/output.png' }] }))
      .mockResolvedValueOnce(new Response(png, { headers: { 'content-type': 'image/png' } }))
    globalThis.fetch = fetchMock

    await expect(provider().generate({ prompt: 'a tree' })).resolves.toEqual([{ data: png, mimeType: 'image/png' }])
    expect(fetchMock.mock.calls[2][0]).toBe('http://muse-service:3000/v1/media/output.png')
    expect(fetchMock.mock.calls[2][1]).toMatchObject({ redirect: 'error' })
    expect(fetchMock.mock.calls[2][1].headers).toBeUndefined()
  })

  it('rejects media URLs outside the configured service origin', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ task_id: 'task-3' }))
      .mockResolvedValueOnce(Response.json({ status: 'completed', data: [{ url: 'http://169.254.169.254/v1/media/private' }] }))
    globalThis.fetch = fetchMock

    await expect(provider().generate({ prompt: 'a tree' })).rejects.toThrow('不属于已配置服务')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not silently ignore reference images or task failures', async () => {
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock
    await expect(provider().generate({ prompt: 'edit', image })).rejects.toThrow('只支持文生图')
    expect(fetchMock).not.toHaveBeenCalled()

    globalThis.fetch = vi.fn(async () => Response.json({ task_id: 'task-4', status: 'failed' }))
    await expect(provider().generate({ prompt: 'a tree' })).rejects.toThrow('图片任务失败')
  })

  it('uses one Muse task per requested image and supports cancellation', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: [{ b64_json: png.toString('base64') }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ b64_json: png.toString('base64') }] }))
    globalThis.fetch = fetchMock
    await expect(provider().generate({ prompt: 'two images', count: 2 })).resolves.toHaveLength(2)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    const controller = new AbortController()
    controller.abort()
    await expect(provider().generate({ prompt: 'cancelled' }, controller.signal)).rejects.toThrow('已取消')
  })
})
