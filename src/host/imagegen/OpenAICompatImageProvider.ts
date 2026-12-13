import { lookup } from 'node:dns'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import type { GeneratedImage, ImageGenProvider, ImageGenRequest, LlmImageConfig } from './types'
import { composeSideBySide, downscaleDataUrlIfNeeded } from './pngCompose'

const IMAGE_GEN_TIMEOUT_MS = 90_000
const EDIT_RETRY_COUNT = 2
const EDIT_RETRY_DELAY_MS = 1500
const REFERENCE_MAX_DIM = 768
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_BASE64_LENGTH = Math.ceil(MAX_IMAGE_BYTES / 3) * 4
const MAX_RESPONSE_BYTES = (MAX_BASE64_LENGTH + 1024) * 4

/** Safe to persist in task logs: never contains provider bodies, URLs or credentials. */
export class ImageProviderError extends Error {
  constructor(message: string, readonly status?: number, readonly retryAfterMs?: number, readonly retryable = false) {
    super(message)
    this.name = 'ImageProviderError'
  }
}

function httpError(status: number, retryAfter: string | null): ImageProviderError {
  let retryAfterMs: number | undefined
  if (retryAfter) {
    const milliseconds = /^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()
    if (Number.isFinite(milliseconds)) retryAfterMs = Math.max(0, Math.min(milliseconds, 300_000))
  }
  return new ImageProviderError(`Image API error ${status}`, status, retryAfterMs, status === 429 || (status >= 500 && status <= 599))
}

/** OpenAI-compatible generations and multipart edits; capability depends on the configured gateway. */
export class OpenAICompatImageProvider implements ImageGenProvider {
  readonly id = 'llm'

  constructor(private readonly config: LlmImageConfig) {}

  async generate(request: ImageGenRequest, signal?: AbortSignal): Promise<GeneratedImage[]> {
    const count = Math.max(1, Math.min(request.count ?? 1, 4))
    const base = this.config.baseUrl.replace(/\/+$/, '')
    let references = (request.images?.length ? request.images : request.image ? [request.image] : [])
      .map((ref) => downscaleDataUrlIfNeeded(ref, REFERENCE_MAX_DIM))
    if (references.length === 2) {
      try {
        references = [composeSideBySide(references[0], references[1])]
      } catch {
        // Non-PNG pairs keep both references using the existing multipart contract.
      }
    }

    const retries = references.length && !request.queueManagedRetry ? EDIT_RETRY_COUNT : 0
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new ImageProviderError('已取消')
      const attemptSignal = this.withTimeout(signal)
      let response: Response
      try {
        response = references.length
          ? await this.generateEdit(base, references, request, count, attemptSignal)
          : await this.generateFromPrompt(base, request, count, attemptSignal)
        if (!response.ok) {
          void response.body?.cancel().catch(() => {})
          throw httpError(response.status, response.headers.get('retry-after'))
        }
      } catch (cause) {
        if (signal?.aborted) throw new ImageProviderError('已取消')
        const networkFailure = cause instanceof TypeError || (cause instanceof Error && ['AbortError', 'TimeoutError'].includes(cause.name))
        const failure = cause instanceof ImageProviderError ? cause
          : new ImageProviderError(networkFailure ? 'Image API 网络连接失败或请求超时' : 'Image API 请求参数或参考图无效', undefined, undefined, networkFailure)
        if (!failure.retryable || attempt >= retries) throw failure
        try {
          await delay(failure.retryAfterMs ?? EDIT_RETRY_DELAY_MS, undefined, { signal })
        } catch {
          throw new ImageProviderError('已取消')
        }
        continue
      }
      // Invalid/unsafe image output must not silently trigger another billable generation.
      return this.parseImages(response, attemptSignal)
    }
  }

  private withTimeout(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(IMAGE_GEN_TIMEOUT_MS)
    return signal ? AbortSignal.any([signal, timeout]) : timeout
  }

  private async generateFromPrompt(base: string, request: ImageGenRequest, count: number, signal: AbortSignal): Promise<Response> {
    return fetch(`${base}/images/generations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.config.apiKey}` },
      body: JSON.stringify({ model: this.config.model, prompt: request.prompt, n: count, size: this.sizeParam(request), response_format: 'b64_json' }),
      signal,
    })
  }

  private async generateEdit(base: string, references: string[], request: ImageGenRequest, count: number, signal: AbortSignal): Promise<Response> {
    const form = new FormData()
    references.forEach((ref, i) => form.append(i === 0 ? 'image' : `image${i + 1}`, dataUrlToBlob(ref), `reference${i + 1}.png`))
    form.append('prompt', request.prompt)
    form.append('model', this.config.model)
    form.append('n', String(count))
    const size = this.sizeParam(request)
    if (size) form.append('size', size)
    return fetch(`${base}/images/edits`, { method: 'POST', headers: { authorization: `Bearer ${this.config.apiKey}` }, body: form, signal })
  }

  private sizeParam(request: ImageGenRequest): string | undefined {
    if (request.width && request.height) return `${request.width}x${request.height}`
    if (request.size) return `${request.size}x${request.size}`
    return undefined
  }

  private async parseImages(response: Response, signal: AbortSignal): Promise<GeneratedImage[]> {
    try {
      if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
        void response.body?.cancel().catch(() => {})
        throw new ImageProviderError('Image API 响应超过大小限制')
      }
      const reader = response.body?.getReader()
      if (!reader) throw new ImageProviderError('Image API returned no images')
      const chunks: Uint8Array[] = []
      let length = 0
      try {
        while (true) {
          signal.throwIfAborted()
          const { done, value } = await reader.read()
          if (done) break
          length += value.byteLength
          if (length > MAX_RESPONSE_BYTES) throw new ImageProviderError('Image API 响应超过大小限制')
          chunks.push(value)
        }
      } finally {
        await reader.cancel().catch(() => {})
      }
      const json = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { data?: Array<{ b64_json?: string; url?: string }> }
      if (!Array.isArray(json?.data) || json.data.length === 0 || json.data.length > 4) throw new ImageProviderError('Image API returned invalid image count')
      const images: GeneratedImage[] = []
      for (const item of json.data) {
        if (typeof item?.b64_json === 'string' && item.b64_json) {
          const b64 = item.b64_json
          if (b64.length > MAX_BASE64_LENGTH || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) {
            throw new ImageProviderError('Image API 图片 base64 无效或超过 20MB')
          }
          images.push(validateImage(Buffer.from(b64, 'base64')))
        } else if (typeof item?.url === 'string') {
          images.push(await downloadImage(item.url, signal))
        } else {
          throw new ImageProviderError('Image API returned invalid image data')
        }
      }
      return images
    } catch (cause) {
      if (cause instanceof ImageProviderError) throw cause
      const networkFailure = cause instanceof TypeError || (cause instanceof Error && (['AbortError', 'TimeoutError'].includes(cause.name)
        || ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE'].includes((cause as NodeJS.ErrnoException).code ?? '')))
      throw new ImageProviderError(networkFailure ? 'Image API 图片连接中断或读取超时' : 'Image API 图片响应格式无效', undefined, undefined, networkFailure)
    }
  }
}

export function validateImage(data: Buffer, contentType?: string): GeneratedImage {
  if (!data.length || data.length > MAX_IMAGE_BYTES) throw new ImageProviderError('Image API 图片为空或超过 20MB')
  let mimeType: string | undefined
  if (data.length >= 33 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && data.toString('ascii', 12, 16) === 'IHDR') mimeType = 'image/png'
  else if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) mimeType = 'image/jpeg'
  else if (data.length >= 16 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(data.toString('ascii', 12, 16))) mimeType = 'image/webp'
  if (!mimeType || (contentType !== undefined && contentType.split(';')[0].trim().toLowerCase() !== mimeType)) {
    throw new ImageProviderError('Image API 图片 MIME 或文件签名无效（仅支持 PNG/JPEG/WebP）')
  }
  return { data, mimeType }
}

/** Only public unicast destinations. IPv6 transition/mapped ranges are deliberately refused. */
export function isPublicImageAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 192 && b === 88 && c === 99)
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113) || address === '168.63.129.16')
  }
  if (family === 6) {
    const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1)
    const [first, second = '0'] = normalized.split(':').map((part) => part || '0')
    const prefix = parseInt(first, 16)
    return prefix >= 0x2000 && prefix <= 0x3fff && prefix !== 0x2002
      && !(prefix === 0x2001 && (parseInt(second, 16) < 0x200 || second === 'db8'))
      && prefix !== 0x3fff
  }
  return false
}

function safeImageUrl(value: string): URL {
  let url: URL
  try { url = new URL(value) } catch { throw new ImageProviderError('Image API 返回的图片 URL 无效') }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || !host || host === 'localhost' || /\.(localhost|local|internal|home|lan)$/.test(host)
    || (isIP(host) && !isPublicImageAddress(host))) {
    throw new ImageProviderError('Image API 返回了不安全的图片 URL；本地网关请返回 b64_json')
  }
  return url
}

/** Validate the actual connection lookup, not a separate DNS preflight (prevents rebinding). */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true, verbatim: true }, (cause, addresses) => {
    if (cause || !addresses.length || addresses.some(({ address }) => !isPublicImageAddress(address))) {
      callback(new ImageProviderError('Image API 图片域名解析失败或指向非公网地址；请使用 b64_json'), '', 4)
      return
    }
    if (options.all) callback(null, addresses)
    else callback(null, addresses[0].address, addresses[0].family)
  })
}

async function downloadImage(value: string, callerSignal: AbortSignal): Promise<GeneratedImage> {
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(30_000)])
  let url = safeImageUrl(value)
  for (let hop = 0; hop <= 3; hop++) {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, { signal, lookup: publicLookup, agent: false }, resolve)
      request.on('error', (cause) => reject(cause instanceof ImageProviderError ? cause : new ImageProviderError('Image API 图片下载连接失败或超时', undefined, undefined, true)))
      request.end()
    })
    try {
      const status = response.statusCode ?? 0
      if ([301, 302, 303, 307, 308].includes(status)) {
        if (hop === 3 || !response.headers.location) throw new ImageProviderError('Image API 图片下载重定向过多或无效')
        let redirected: URL
        try { redirected = new URL(response.headers.location, url) } catch { throw new ImageProviderError('Image API 图片重定向 URL 无效') }
        url = safeImageUrl(redirected.href)
        continue
      }
      if (status < 200 || status >= 300) throw httpError(status, typeof response.headers['retry-after'] === 'string' ? response.headers['retry-after'] : null)
      const mime = response.headers['content-type'] ?? ''
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime.split(';')[0].trim().toLowerCase())) throw new ImageProviderError('Image API 图片下载 MIME 无效')
      if (Number(response.headers['content-length']) > MAX_IMAGE_BYTES) throw new ImageProviderError('Image API 图片超过 20MB')
      const chunks: Buffer[] = []
      let length = 0
      for await (const chunk of response) {
        signal.throwIfAborted()
        const bytes = Buffer.from(chunk)
        length += bytes.length
        if (length > MAX_IMAGE_BYTES) throw new ImageProviderError('Image API 图片超过 20MB')
        chunks.push(bytes)
      }
      return validateImage(Buffer.concat(chunks), mime)
    } finally {
      response.destroy()
    }
  }
  throw new ImageProviderError('Image API 图片下载失败')
}

function dataUrlToBlob(dataUrl: string): Blob {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/.exec(dataUrl)
  if (!match) throw new ImageProviderError('参考图格式无效（应为 data URL）')
  const bytes = dataUrl.includes(';base64,') ? Buffer.from(match[2], 'base64') : Buffer.from(decodeURIComponent(match[2]), 'utf8')
  return new Blob([bytes], { type: match[1] || 'image/png' })
}
