import type { ImageGenService } from '../imagegen/ImageGenService'
import type { ImageGenRequest } from '../imagegen/types'
import { ComicError, type ComicGeneratedPanelResult, type ComicImageProvider, type ComicPanelGenerationInput } from './types'

export class OnlineComicProvider implements ComicImageProvider {
  readonly kind = 'online' as const

  constructor(
    private readonly buildImageGen: () => ImageGenService,
    private readonly backendId?: string,
    private readonly modelOverride?: string,
  ) {}

  async generatePanel(input: ComicPanelGenerationInput, signal?: AbortSignal): Promise<ComicGeneratedPanelResult> {
    const imageGen = this.buildImageGen()
    const refs = (input.referenceDataUrls ?? []).filter(Boolean)
    const request: ImageGenRequest = {
      prompt: input.prompt,
      negativePrompt: input.negativePrompt,
      width: input.width,
      height: input.height,
      count: 1,
      queueManagedRetry: true,
      ...(this.modelOverride ? { model: this.modelOverride } : {}),
      ...(input.seed !== undefined ? { seed: input.seed } : {}),
      ...(input.denoise !== undefined ? { denoise: input.denoise } : {}),
      ...(refs.length === 1 ? { image: refs[0] } : {}),
      ...(refs.length > 0 ? { images: refs } : {}),
    }

    try {
      const results = this.backendId
        ? await imageGen.generateByBackend(this.backendId, request, signal)
        : await imageGen.generate('llm', request, signal)
      const first = results[0]
      if (!first || !first.data?.length) {
        throw new ComicError('PLAN_INVALID', '图片服务未返回有效图片', 502, true)
      }
      return {
        panelIndex: input.panelIndex,
        data: first.data,
        mimeType: first.mimeType || 'image/png',
        seed: typeof first.meta?.seed === 'number' ? first.meta.seed : (input.seed ?? null),
        meta: first.meta,
      }
    } catch (cause) {
      if (cause instanceof ComicError) throw cause
      const msg = cause instanceof Error ? cause.message : String(cause)
      if (signal?.aborted || /取消|aborted/i.test(msg)) {
        throw new ComicError('CANCELLED', '用户取消生成', 499, false)
      }
      if (/401|403|unauthorized|forbidden|认证失败/i.test(msg)) {
        throw new ComicError('PROVIDER_AUTH', `图片 API 鉴权失败，请检查 API Key 与模型权限：${msg}`, 401, false)
      }
      if (/429|rate.?limit|限流/i.test(msg)) {
        throw new ComicError('RATE_LIMIT', `图片 API 触发限流，请稍后重试：${msg}`, 429, true)
      }
      if (/timeout|timed out|504|524/i.test(msg)) {
        throw new ComicError('PROVIDER_TIMEOUT', `图片生成超时：${msg}`, 504, true)
      }
      throw new ComicError('PLAN_INVALID', `在线生图失败：${msg}`, 502, true)
    }
  }
}
