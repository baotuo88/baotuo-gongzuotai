import { EventEmitter } from 'node:events'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ImageProviderError, isPublicImageAddress, OpenAICompatImageProvider } from './OpenAICompatImageProvider'

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn(), delay: vi.fn() }))
vi.mock('node:dns', () => ({ lookup: mocks.lookup }))
vi.mock('node:http', () => ({ request: mocks.request }))
vi.mock('node:https', () => ({ request: mocks.request }))
vi.mock('node:timers/promises', () => ({ setTimeout: mocks.delay }))

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=', 'base64')
const image = `data:image/png;base64,${png.toString('base64')}`
const provider = () => new OpenAICompatImageProvider({ baseUrl: 'https://gateway.example/v1', apiKey: 'synthetic-key', model: 'mock-model' })
const success = () => Response.json({ data: [{ b64_json: png.toString('base64') }] })
const originalFetch = globalThis.fetch
let replies: Array<{ status?: number; headers?: Record<string, string | undefined>; chunks?: Buffer[]; hang?: boolean }>

beforeEach(() => {
  vi.clearAllMocks()
  mocks.delay.mockResolvedValue(undefined)
  mocks.lookup.mockImplementation((_host, _options, callback) => callback(null, [{ address: '93.184.216.34', family: 4 }]))
  replies = []
  mocks.request.mockImplementation((url: URL, options, callback) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void }
    req.end = () => queueMicrotask(() => {
      const ready = (cause?: Error | null) => {
        if (cause) { req.emit('error', cause); return }
        const reply = replies.shift() ?? {}
        if (reply.hang) {
          const abort = () => req.emit('error', new Error('synthetic-secret in raw socket error'))
          if (options.signal.aborted) abort()
          else options.signal.addEventListener('abort', abort, { once: true })
          return
        }
        const response = Object.assign(Readable.from(reply.chunks ?? [png]), {
          statusCode: reply.status ?? 200,
          headers: reply.headers ?? { 'content-type': 'image/png' },
        })
        callback(response)
      }
      const host = url.hostname.replace(/^\[|\]$/g, '')
      if (isIP(host)) ready()
      else options.lookup(host, { all: true }, ready)
    })
    return req
  })
})
afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

function returnsUrl(url: string) {
  globalThis.fetch = vi.fn(async () => Response.json({ data: [{ url }] }))
}

describe('OpenAI retry ownership and redaction', () => {
  it.each([400, 401, 403, 404, 422])('does not retry edits HTTP %s or expose upstream response bodies', async (status) => {
    globalThis.fetch = vi.fn(async () => new Response('private prompt / synthetic credential', { status }))
    const failure = await provider().generate({ prompt: 'p', image }).catch((cause) => cause)
    expect(failure).toBeInstanceOf(ImageProviderError)
    expect(failure).toMatchObject({ status, retryable: false, message: `Image API error ${status}` })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    expect(mocks.delay).not.toHaveBeenCalled()
  })

  it.each([429, 500, 502, 503, 504])('retries transient edits HTTP %s by default', async (status) => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response('hidden', { status, headers: { 'retry-after': '2' } })).mockImplementation(success)
    expect(await provider().generate({ prompt: 'p', image })).toHaveLength(1)
    expect(globalThis.fetch).toHaveBeenCalledTimes(2)
    expect(mocks.delay).toHaveBeenCalledWith(2000, undefined, { signal: undefined })
  })

  it.each([429, 503])('passes retry classification to queue without provider retry for HTTP %s', async (status) => {
    globalThis.fetch = vi.fn(async () => new Response('must not escape', { status, headers: { 'retry-after': '3' } }))
    await expect(provider().generate({ prompt: 'p', image, queueManagedRetry: true })).rejects.toMatchObject({ status, retryAfterMs: 3000, retryable: true })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('supports Retry-After dates and caps long waits', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 429, headers: { 'retry-after': new Date(Date.now() + 3600_000).toUTCString() } }))
    await expect(provider().generate({ prompt: 'p', queueManagedRetry: true })).rejects.toMatchObject({ retryAfterMs: 300_000 })
  })

  it('retries only network failures, with redacted errors and a bounded attempt count', async () => {
    globalThis.fetch = vi.fn(async () => { throw new TypeError('fetch failed private URL and credential') })
    await expect(provider().generate({ prompt: 'p', image })).rejects.toMatchObject({ message: 'Image API 网络连接失败或请求超时', retryable: true })
    expect(globalThis.fetch).toHaveBeenCalledTimes(3)
    vi.mocked(globalThis.fetch).mockClear()
    await expect(provider().generate({ prompt: 'p', image, queueManagedRetry: true })).rejects.toMatchObject({ retryable: true })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('retains single-attempt normal text-to-image behavior and honors cancellation', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 503 }))
    await expect(provider().generate({ prompt: 'p' })).rejects.toMatchObject({ status: 503 })
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    const controller = new AbortController()
    controller.abort()
    await expect(provider().generate({ prompt: 'p', image }, controller.signal)).rejects.toThrow('已取消')
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('does not retry local format errors or invalid provider output', async () => {
    globalThis.fetch = vi.fn(async () => Response.json({ data: [{ b64_json: 'bm90IGFuIGltYWdl' }] }))
    await expect(provider().generate({ prompt: 'p', image })).rejects.toThrow(/签名/)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    await expect(provider().generate({ prompt: 'p', image: 'invalid' })).rejects.toThrow(/参考图格式/)
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('OpenAI image URL boundary', () => {
  it.each([
    'http://127.0.0.1/a', 'http://2130706433/a', 'http://0x7f000001/a', 'http://10.0.0.1/a',
    'http://172.16.0.1/a', 'http://192.168.1.1/a', 'http://169.254.169.254/latest/meta-data',
    'http://100.100.100.200/a', 'http://168.63.129.16/a', 'http://localhost/a', 'http://localhost./a',
    'http://metadata.google.internal/a', 'http://[::1]/a', 'http://[::ffff:127.0.0.1]/a',
    'http://[fe80::1]/a', 'http://[fc00::1]/a', 'ftp://cdn.example/a', 'file:///tmp/a',
    'https://name:secret@cdn.example/a',
  ])('refuses unsafe returned URL %s before connecting', async (url) => {
    returnsUrl(url)
    await expect(provider().generate({ prompt: 'p' })).rejects.toThrow(/不安全.*b64_json/)
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('rejects a local URL even from an explicitly local OpenAI gateway', async () => {
    returnsUrl('http://127.0.0.1/result.png')
    await expect(new OpenAICompatImageProvider({ baseUrl: 'http://127.0.0.1:8000/v1', apiKey: '', model: 'mock' }).generate({ prompt: 'p' })).rejects.toThrow(/b64_json/)
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('checks DNS in the connection lookup and rejects any private answer', async () => {
    returnsUrl('https://cdn.example/result.png')
    mocks.lookup.mockImplementation((_host, _options, callback) => callback(null, [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }]))
    await expect(provider().generate({ prompt: 'p' })).rejects.toThrow(/非公网地址/)
    expect(mocks.lookup).toHaveBeenCalledTimes(1)
    expect(mocks.request.mock.calls[0][1]).toMatchObject({ lookup: expect.any(Function), agent: false })
  })

  it('downloads public images without sending provider authorization', async () => {
    returnsUrl('https://cdn.example/result.png')
    const result = await provider().generate({ prompt: 'p' })
    expect(result[0]).toEqual({ data: png, mimeType: 'image/png' })
    expect(mocks.request.mock.calls[0][1].headers).toBeUndefined()
  })

  it('rechecks each redirect and prevents DNS rebinding on the next hop', async () => {
    returnsUrl('https://cdn.example/one')
    replies.push({ status: 302, headers: { location: '/two' } })
    mocks.lookup.mockImplementationOnce((_host, _options, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }]))
      .mockImplementationOnce((_host, _options, cb) => cb(null, [{ address: '10.0.0.1', family: 4 }]))
    await expect(provider().generate({ prompt: 'p' })).rejects.toThrow(/非公网地址/)
    expect(mocks.request).toHaveBeenCalledTimes(2)
  })

  it('blocks a redirect to metadata before opening the destination', async () => {
    returnsUrl('https://cdn.example/one')
    replies.push({ status: 302, headers: { location: 'http://169.254.169.254/secret' } })
    await expect(provider().generate({ prompt: 'p' })).rejects.toThrow(/不安全/)
    expect(mocks.request).toHaveBeenCalledTimes(1)
  })

  it('permits relative public redirects and caps redirect loops', async () => {
    returnsUrl('https://cdn.example/one')
    replies.push({ status: 302, headers: { location: '/two' } })
    expect(await provider().generate({ prompt: 'p' })).toHaveLength(1)
    expect(mocks.request.mock.calls[1][0].href).toBe('https://cdn.example/two')
    replies.push(...Array.from({ length: 4 }, () => ({ status: 302, headers: { location: '/loop' } })))
    await expect(provider().generate({ prompt: 'p' })).rejects.toThrow(/重定向过多/)
  })

  it('has a download deadline and redacts socket errors', async () => {
    returnsUrl('https://cdn.example/hang')
    replies.push({ hang: true })
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      if (ms !== 30_000) return timeout(ms)
      const controller = new AbortController()
      queueMicrotask(() => controller.abort())
      return controller.signal
    })
    await expect(provider().generate({ prompt: 'p' })).rejects.toThrow('Image API 图片下载连接失败或超时')
  })

  it.each([
    { headers: { 'content-type': 'text/html' }, chunks: [png], error: /MIME/ },
    { headers: { 'content-type': 'image/jpeg' }, chunks: [png], error: /签名/ },
    { headers: { 'content-type': 'image/png' }, chunks: [Buffer.from('<html>')], error: /签名/ },
    { headers: { 'content-type': 'image/png', 'content-length': String(21 * 1024 * 1024) }, error: /20MB/ },
    { headers: { 'content-type': 'image/png' }, chunks: [Buffer.alloc(11 * 1024 * 1024), Buffer.alloc(10 * 1024 * 1024)], error: /20MB/ },
  ])('validates downloaded MIME, signature and streaming size', async (reply) => {
    returnsUrl('https://cdn.example/image')
    replies.push(reply)
    await expect(provider().generate({ prompt: 'p' })).rejects.toThrow(reply.error)
  })

  it('only admits public unicast address families', () => {
    for (const ip of ['0.0.0.0', '224.0.0.1', '198.18.1.1', '192.0.2.1', '::', 'ff02::1', '2002:7f00:1::', '2001:db8::1']) expect(isPublicImageAddress(ip)).toBe(false)
    for (const ip of ['93.184.216.34', '2606:4700:4700::1111']) expect(isPublicImageAddress(ip)).toBe(true)
  })
})

describe('OpenAI bounded base64', () => {
  it.each(['!!!!', 'abc', 'PHN2Zz48L3N2Zz4=', 'A'.repeat(Math.ceil(20 * 1024 * 1024 / 3) * 4 + 4)])('rejects invalid, non-raster or oversized base64', async (b64_json) => {
    globalThis.fetch = vi.fn(async () => Response.json({ data: [{ b64_json }] }))
    await expect(provider().generate({ prompt: 'p' })).rejects.toThrow(/base64|签名|20MB/)
  })

  it('distinguishes malformed JSON from a retryable network failure', async () => {
    globalThis.fetch = vi.fn(async () => new Response('{private broken response'))
    await expect(provider().generate({ prompt: 'p' })).rejects.toMatchObject({ retryable: false, message: 'Image API 图片响应格式无效' })
    globalThis.fetch = vi.fn(async () => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError('synthetic private network detail')) },
    })))
    await expect(provider().generate({ prompt: 'p' })).rejects.toMatchObject({ retryable: true, message: 'Image API 图片连接中断或读取超时' })
  })

  it('rejects oversized JSON headers without reading the response', async () => {
    globalThis.fetch = vi.fn(async () => new Response('{}', { headers: { 'content-length': String(200 * 1024 * 1024) } }))
    await expect(provider().generate({ prompt: 'p' })).rejects.toThrow(/大小限制/)
  })
})
