import { setTimeout as delay } from 'node:timers/promises'
import { ImageProviderError, validateImage } from './OpenAICompatImageProvider'
import type { GeneratedImage, ImageGenProvider, ImageGenRequest, LlmImageConfig } from './types'

const TASK_TIMEOUT_MS = 10 * 60_000
const POLL_INTERVAL_MS = 1_500
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_JSON_BYTES = 2 * 1024 * 1024
const MAX_BASE64_BYTES = Math.ceil(MAX_IMAGE_BYTES / 3) * 4

type MuseImageItem = { b64_json?: unknown; url?: unknown; image_url?: unknown }
type MuseResponse = {
  id?: unknown
  task_id?: unknown
  taskId?: unknown
  status?: unknown
  data?: unknown
  result?: unknown
  error?: unknown
}

/** Muse2API's image endpoint is asynchronous; chat remains on the regular OpenAI-compatible text path. */
export class Muse2ApiImageProvider implements ImageGenProvider {
  readonly id = 'muse2api'

  constructor(private readonly config: LlmImageConfig) {}

  async generate(request: ImageGenRequest, signal?: AbortSignal): Promise<GeneratedImage[]> {
    if (request.image || request.images?.length) {
      throw new ImageProviderError('Muse2API 图片模式当前只支持文生图；参考图编辑请使用 OpenAI 兼容编辑端点或本地 ComfyUI')
    }
    const count = Math.max(1, Math.min(request.count ?? 1, 4))
    const timeout = AbortSignal.timeout(TASK_TIMEOUT_MS)
    const operationSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    const images: GeneratedImage[] = []
    try {
      // Muse2API accepts n=1 per task. Run requested copies sequentially to avoid
      // overwhelming a self-hosted account/session gateway with parallel jobs.
      for (let index = 0; index < count; index++) {
        operationSignal.throwIfAborted()
        images.push(await this.generateOne(request, operationSignal))
      }
      return images
    } catch (cause) {
      if (signal?.aborted) throw new ImageProviderError('已取消')
      if (operationSignal.aborted) throw new ImageProviderError('Muse2API 图片任务超时', undefined, undefined, true)
      if (cause instanceof ImageProviderError) throw cause
      const networkFailure = cause instanceof TypeError || (cause instanceof Error && ['AbortError', 'TimeoutError'].includes(cause.name))
      throw new ImageProviderError(networkFailure ? 'Muse2API 图片 API 连接失败或请求超时' : 'Muse2API 图片响应格式无效', undefined, undefined, networkFailure)
    }
  }

  private async generateOne(request: ImageGenRequest, signal: AbortSignal): Promise<GeneratedImage> {
    const base = this.config.baseUrl.trim().replace(/\/+$/, '')
    let response: Response
    try {
      response = await fetch(`${base}/images/generations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.config.apiKey}` },
        body: JSON.stringify({
          model: request.model || this.config.model,
          prompt: request.prompt,
          n: 1,
          async: true,
          ...(request.width && request.height ? { size: `${request.width}x${request.height}` } : request.size ? { size: `${request.size}x${request.size}` } : {}),
        }),
        signal,
      })
    } catch (cause) {
      if (signal.aborted) throw cause
      throw new ImageProviderError('Muse2API 图片 API 连接失败或请求超时', undefined, undefined, true)
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      const retryable = response.status === 429 || response.status >= 500
      throw new ImageProviderError(`Muse2API 图片请求失败（HTTP ${response.status}）`, response.status, undefined, retryable)
    }

    const payload = await readJson(response, MAX_JSON_BYTES)
    const directImage = await this.extractImage(payload, signal)
    if (directImage) return directImage

    const taskId = getTaskId(payload)
    if (!taskId) throw new ImageProviderError('Muse2API 未返回图片或任务编号')
    const taskUrl = `${base}/images/tasks/${encodeURIComponent(taskId)}`
    while (true) {
      await delay(POLL_INTERVAL_MS, undefined, { signal })
      let taskResponse: Response
      try {
        taskResponse = await fetch(taskUrl, {
          headers: { authorization: `Bearer ${this.config.apiKey}` },
          signal,
        })
      } catch (cause) {
        if (signal.aborted) throw cause
        throw new ImageProviderError('Muse2API 图片任务查询失败', undefined, undefined, true)
      }
      if (!taskResponse.ok) {
        void taskResponse.body?.cancel().catch(() => {})
        const retryable = taskResponse.status === 429 || taskResponse.status >= 500
        throw new ImageProviderError(`Muse2API 图片任务查询失败（HTTP ${taskResponse.status}）`, taskResponse.status, undefined, retryable)
      }
      const task = await readJson(taskResponse, MAX_JSON_BYTES)
      const taskRecord = asRecord(task)
      const status = String(taskRecord?.status ?? '').toLowerCase()
      if (['failed', 'error', 'cancelled', 'canceled'].includes(status)) {
        throw new ImageProviderError('Muse2API 图片任务失败；请检查 Muse 服务端任务状态后重试')
      }
      const image = await this.extractImage(task, signal)
      if (image) return image
      if (['completed', 'complete', 'success', 'succeeded', 'done'].includes(status)) {
        throw new ImageProviderError('Muse2API 图片任务已完成，但未返回可下载的图片')
      }
    }
  }

  private async extractImage(value: unknown, signal: AbortSignal): Promise<GeneratedImage | null> {
    const root = asRecord(value)
    if (!root) return null
    const nested = asRecord(root.result)
    const items = Array.isArray(root.data) ? root.data : Array.isArray(nested?.data) ? nested.data : []
    const item = (items[0] && asRecord(items[0])) as MuseImageItem | null
      ?? (asRecord(root.image) as MuseImageItem | null)
      ?? (nested as MuseImageItem | null)
    if (!item) return null
    if (typeof item.b64_json === 'string') {
      const encoded = item.b64_json
      if (!encoded || encoded.length > MAX_BASE64_BYTES || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
        throw new ImageProviderError('Muse2API 返回的图片数据无效或超过 20MB')
      }
      return validateImage(Buffer.from(encoded, 'base64'))
    }
    const url = typeof item.url === 'string' ? item.url : typeof item.image_url === 'string' ? item.image_url : ''
    if (!url) return null
    if (url.startsWith('data:image/')) {
      const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
      if (!match || match[1].length > MAX_BASE64_BYTES) throw new ImageProviderError('Muse2API 返回的图片 Data URL 无效')
      return validateImage(Buffer.from(match[1], 'base64'))
    }
    return this.downloadConfiguredMedia(url, signal)
  }

  private async downloadConfiguredMedia(value: string, signal: AbortSignal): Promise<GeneratedImage> {
    let media: URL
    let base: URL
    try {
      base = new URL(this.config.baseUrl)
      media = new URL(value, `${base.href.replace(/\/+$/, '')}/`)
    } catch {
      throw new ImageProviderError('Muse2API 返回的媒体地址无效')
    }
    const prefix = `${base.pathname.replace(/\/+$/, '')}/media/`
    if (media.origin !== base.origin || media.username || media.password || media.hash || !media.pathname.startsWith(prefix)) {
      throw new ImageProviderError('Muse2API 图片地址不属于已配置服务的媒体路径')
    }
    let response: Response
    try {
      response = await fetch(media.href, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) })
    } catch {
      if (signal.aborted) throw new ImageProviderError('已取消')
      throw new ImageProviderError('Muse2API 图片下载失败或超时', undefined, undefined, true)
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw new ImageProviderError(`Muse2API 图片下载失败（HTTP ${response.status}）`, response.status, undefined, response.status >= 500)
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
      void response.body?.cancel().catch(() => {})
      throw new ImageProviderError('Muse2API 图片超过 20MB')
    }
    const reader = response.body?.getReader()
    if (!reader) throw new ImageProviderError('Muse2API 图片响应为空')
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        signal.throwIfAborted()
        const { done, value: chunk } = await reader.read()
        if (done) break
        size += chunk.byteLength
        if (size > MAX_IMAGE_BYTES) throw new ImageProviderError('Muse2API 图片超过 20MB')
        chunks.push(chunk)
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    return validateImage(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))), contentType)
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function getTaskId(value: unknown): string {
  const root = asRecord(value)
  if (!root) return ''
  const nested = asRecord(root.data)
  const taskId = root.task_id ?? root.taskId ?? root.id ?? nested?.task_id ?? nested?.taskId ?? nested?.id
  return typeof taskId === 'string' && taskId.trim().length <= 300 ? taskId.trim() : ''
}

async function readJson(response: Response, limit: number): Promise<unknown> {
  if (Number(response.headers.get('content-length')) > limit) {
    void response.body?.cancel().catch(() => {})
    throw new ImageProviderError('Muse2API 图片响应超过大小限制')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new ImageProviderError('Muse2API 返回空响应')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new ImageProviderError('Muse2API 图片响应超过大小限制')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  try {
    return JSON.parse(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8')) as unknown
  } catch {
    throw new ImageProviderError('Muse2API 图片响应格式无效')
  }
}
