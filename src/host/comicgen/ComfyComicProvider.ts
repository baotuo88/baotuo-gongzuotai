import type { ComicWorkflowRecord } from '../../shared/comic/types'
import { ComfyUIProvider } from '../imagegen/ComfyUIProvider'
import type { ComfyUiConfig } from '../imagegen/types'
import { assertSafeEndpointUrl } from './ComicPromptBuilder'
import { ComicError, type ComicGeneratedPanelResult, type ComicImageProvider, type ComicPanelGenerationInput } from './types'

export class ComfyComicProvider implements ComicImageProvider {
  readonly kind = 'comfyui' as const
  private readonly provider: ComfyUIProvider

  constructor(
    config: ComfyUiConfig,
    private readonly workflow?: ComicWorkflowRecord | null,
  ) {
    assertSafeEndpointUrl(config.server, 'ComfyUI 服务地址')
    this.provider = new ComfyUIProvider(config)
  }

  async generatePanel(input: ComicPanelGenerationInput, signal?: AbortSignal): Promise<ComicGeneratedPanelResult> {
    try {
      let generated
      if (this.workflow) {
        if (!this.workflow.enabled) {
          throw new ComicError('WORKFLOW_INVALID', `ComfyUI 工作流「${this.workflow.name}」尚未启用，请在工作流管理中核验并启用`, 400, false)
        }
        generated = await this.provider.executeMappedWorkflow(
          this.workflow.workflow,
          this.workflow.mapping,
          {
            positivePrompt: input.prompt,
            negativePrompt: input.negativePrompt,
            width: input.width,
            height: input.height,
            seed: input.seed,
            steps: input.steps,
            cfg: input.cfg,
            denoise: input.denoise,
            referenceImageDataUrl: input.referenceDataUrls?.[0],
            styleImageDataUrl: input.styleRefDataUrl,
            characterImageDataUrl: input.characterRefDataUrl,
            existingPromptId: input.existingPromptId,
            onPromptSubmitted: input.onPromptSubmitted,
          },
          signal,
        )
      } else {
        const refs = (input.referenceDataUrls ?? []).slice(0, 2)
        generated = await this.provider.generate(
          {
            prompt: input.prompt,
            negativePrompt: input.negativePrompt,
            width: input.width,
            height: input.height,
            count: 1,
            seed: input.seed,
            steps: input.steps,
            cfg: input.cfg,
            denoise: input.denoise,
            ...(refs.length === 1 ? { image: refs[0] } : {}),
            ...(refs.length > 0 ? { images: refs } : {}),
          },
          signal,
        )
      }

      const first = generated[0]
      if (!first || !first.data?.length) {
        throw new ComicError('WORKFLOW_INVALID', 'ComfyUI 未产出有效图片', 502, true)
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
        throw new ComicError('CANCELLED', '用户取消 ComfyUI 生成（已丢弃后续迟到结果，不会强行中断他人任务）', 499, false)
      }
      if (/显存|out of memory|cuda/i.test(msg)) {
        throw new ComicError('GPU_OOM', msg, 507, false)
      }
      if (/工作流|节点|workflow|rejected|mapping/i.test(msg)) {
        throw new ComicError('WORKFLOW_INVALID', msg, 400, false)
      }
      if (/超时|timeout/i.test(msg)) {
        throw new ComicError('PROVIDER_TIMEOUT', msg, 504, true)
      }
      throw new ComicError('WORKFLOW_INVALID', `ComfyUI 生成失败：${msg}`, 502, true)
    }
  }

  async inspectNodes(workflow: Record<string, unknown>, signal?: AbortSignal) {
    return this.provider.inspectWorkflowNodes(workflow, signal)
  }
}
