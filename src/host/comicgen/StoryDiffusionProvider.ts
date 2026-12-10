import type { StoryDiffusionAnchorPlan, StoryDiffusionConfig } from '../../shared/comic/types'
import { assertSafeEndpointUrl } from './ComicPromptBuilder'
import {
  ComicError,
  type ComicBatchGenerationInput,
  type ComicGeneratedPanelResult,
  type ComicImageProvider,
} from './types'

export interface StoryDiffusionHealthResponse {
  ok: boolean
  workerVersion?: string
  ready?: boolean
  modelReady?: boolean
  message?: string
}

export interface StoryDiffusionSystemInfo {
  cuda?: boolean
  gpuName?: string
  vramBytes?: number
  ramBytes?: number
  modelId?: string
  mode?: 'text-only' | 'photomaker'
  supportsRegenerate?: boolean
  experimental16Gb?: boolean
  upstreamCommit?: string
  capabilities?: Record<string, unknown>
}

interface WorkerTaskStatus {
  taskId: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
  stage?: string
  message?: string
  errorCode?: string
  completedPanels?: Array<{ panelIndex: number; resultId: string; seed?: number }>
}

/**
 * StoryDiffusion 独立 Python Worker 客户端（遵循 TECH_SPEC 8.2 契约）。
 * - 默认绑定 127.0.0.1:8196，Bearer Token 鉴权
 * - 远程模式仅允许显式配置 HTTPS 地址
 * - 按 anchorPlan 提交隐藏锚点并在结果映射时剔除锚点，严格按 panelIndex 对齐用户分镜
 */
export class StoryDiffusionProvider implements ComicImageProvider {
  readonly kind = 'storydiffusion' as const
  private readonly base: string
  private readonly token: string
  private readonly modelId: string
  private readonly mode: 'text-only' | 'photomaker'
  private readonly lowVram: boolean

  constructor(config: StoryDiffusionConfig & { token?: string }) {
    const parsed = assertSafeEndpointUrl(config.endpoint || 'http://127.0.0.1:8196', 'StoryDiffusion 服务地址')
    const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname.toLowerCase())
    if (!isLoopback && parsed.protocol !== 'https:') {
      throw new ComicError(
        'CONFIG_MISSING',
        '远程 StoryDiffusion 服务必须使用 HTTPS 协议（本地服务请使用 http://127.0.0.1:8196）',
        400,
      )
    }
    this.base = parsed.toString().replace(/\/+$/, '')
    this.token = config.token ?? ''
    this.modelId = config.modelId || 'SG161222/RealVisXL_V4.0'
    this.mode = config.mode || 'text-only'
    this.lowVram = config.lowVram !== false
  }

  private headers(jsonBody = false): Record<string, string> {
    return {
      ...(jsonBody ? { 'Content-Type': 'application/json' } : {}),
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    }
  }

  async checkHealth(signal?: AbortSignal): Promise<StoryDiffusionHealthResponse> {
    try {
      const res = await fetch(`${this.base}/health`, {
        headers: this.headers(),
        signal: signal ?? AbortSignal.timeout(6000),
      })
      if (res.status === 401 || res.status === 403) {
        return { ok: false, ready: false, modelReady: false, message: 'StoryDiffusion Token 鉴权失败，请核对本地 Token' }
      }
      if (!res.ok) {
        return { ok: false, ready: false, modelReady: false, message: `StoryDiffusion 返回 HTTP ${res.status}` }
      }
      const data = (await res.json()) as Record<string, unknown>
      return {
        ok: true,
        workerVersion: typeof data.workerVersion === 'string' ? data.workerVersion : 'unknown',
        ready: data.ready === true,
        modelReady: data.modelReady === true,
        message: typeof data.message === 'string' ? data.message : (data.ready ? 'StoryDiffusion Worker 已就绪' : 'Worker 已启动但模型未加载'),
      }
    } catch (cause) {
      return {
        ok: false,
        ready: false,
        modelReady: false,
        message: `无法连接 StoryDiffusion Worker（${this.base}）：${cause instanceof Error ? cause.message : String(cause)}`,
      }
    }
  }

  async getSystemInfo(signal?: AbortSignal): Promise<StoryDiffusionSystemInfo | null> {
    try {
      const res = await fetch(`${this.base}/system/info`, {
        headers: this.headers(),
        signal: signal ?? AbortSignal.timeout(6000),
      })
      if (!res.ok) return null
      return (await res.json()) as StoryDiffusionSystemInfo
    } catch {
      return null
    }
  }

  async generateBatch(input: ComicBatchGenerationInput, signal?: AbortSignal): Promise<ComicGeneratedPanelResult[]> {
    const body = {
      jobId: input.jobId,
      modelId: this.modelId,
      mode: this.mode,
      lowVram: this.lowVram,
      seed: input.seed,
      width: input.width,
      height: input.height,
      characters: input.characters.map((c) => ({ id: c.id, name: c.name, description: c.description })),
      panels: input.pages.map((p) => ({
        panelIndex: p.index,
        scene: p.scene,
        prompt: p.imagePrompt,
        negativePrompt: p.negativePrompt,
        characterIds: p.characterIds,
      })),
      anchorPlan: input.anchorPlan,
      stylePrompt: input.style.prompts.positive,
      negativePrompt: input.style.prompts.negative,
    }

    const submitRes = await fetch(`${this.base}/comic/generate`, {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify(body),
      signal: signal ?? AbortSignal.timeout(30_000),
    }).catch((err) => {
      throw new ComicError('CONFIG_MISSING', `无法连接 StoryDiffusion Worker：${err instanceof Error ? err.message : String(err)}`, 502, false)
    })

    if (submitRes.status === 401 || submitRes.status === 403) {
      throw new ComicError('PROVIDER_AUTH', 'StoryDiffusion Worker 鉴权失败，请检查 Token', 401, false)
    }
    if (!submitRes.ok) {
      const errJson = (await submitRes.json().catch(() => null)) as { error?: string; errorCode?: string } | null
      if (errJson?.errorCode === 'GPU_OOM' || /out of memory|cuda/i.test(errJson?.error ?? '')) {
        throw new ComicError('GPU_OOM', errJson?.error || 'StoryDiffusion 显存不足（建议 20GB+ 显存或开启 16GB 实验低显存模式）', 507, false)
      }
      throw new ComicError('ENGINE_UNSUPPORTED', errJson?.error || `StoryDiffusion 提交失败（HTTP ${submitRes.status}）`, submitRes.status, false)
    }

    const { workerJobId } = (await submitRes.json()) as { workerJobId?: string }
    if (!workerJobId) throw new ComicError('ENGINE_UNSUPPORTED', 'StoryDiffusion 未返回 workerJobId', 502, false)

    const fetched = new Map<number, ComicGeneratedPanelResult>()
    const expectedOutputIndices = new Set(input.anchorPlan.outputPanelIndices)
    const userIndexByRawIndex = new Map<number, number>()
    input.anchorPlan.outputPanelIndices.forEach((rawIdx, pos) => {
      const page = input.pages[pos]
      if (page) userIndexByRawIndex.set(rawIdx, page.index)
    })

    const deadline = Date.now() + 20 * 60_000
    while (Date.now() < deadline) {
      if (signal?.aborted) {
        await this.cancelWorkerJob(workerJobId)
        throw new ComicError('CANCELLED', '已请求 StoryDiffusion 在安全边界停止', 499, false)
      }

      const pollRes = await fetch(`${this.base}/tasks/${encodeURIComponent(workerJobId)}`, {
        headers: this.headers(),
        signal,
      })
      if (!pollRes.ok) {
        throw new ComicError('PROVIDER_TIMEOUT', `查询 StoryDiffusion 任务失败（HTTP ${pollRes.status}）`, 502, true)
      }
      const status = (await pollRes.json()) as WorkerTaskStatus
      if (status.stage) input.onStage?.(status.stage)

      for (const item of status.completedPanels ?? []) {
        // 严格区分内部锚点与对外用户分镜，只拉取 outputPanelIndices 内的结果。
        const mappedPanelIndex = expectedOutputIndices.has(item.panelIndex)
          ? userIndexByRawIndex.get(item.panelIndex)
          : (item.panelIndex >= 1 && item.panelIndex <= input.pages.length ? item.panelIndex : undefined)
        if (mappedPanelIndex === undefined || fetched.has(mappedPanelIndex)) continue

        const imgRes = await fetch(
          `${this.base}/tasks/${encodeURIComponent(workerJobId)}/results/${encodeURIComponent(item.resultId)}`,
          { headers: this.headers(), signal },
        )
        if (!imgRes.ok) continue
        const buf = Buffer.from(await imgRes.arrayBuffer())
        const panelResult: ComicGeneratedPanelResult = {
          panelIndex: mappedPanelIndex,
          data: buf,
          mimeType: imgRes.headers.get('content-type') || 'image/png',
          seed: item.seed ?? input.seed,
          meta: { workerJobId, resultId: item.resultId },
        }
        fetched.set(mappedPanelIndex, panelResult)
        input.onPanelDone?.(panelResult)
      }

      if (status.status === 'completed') break
      if (status.status === 'cancelled') {
        throw new ComicError('CANCELLED', status.message || 'StoryDiffusion 任务已取消', 499, false)
      }
      if (status.status === 'failed') {
        if (status.errorCode === 'GPU_OOM' || /out of memory|cuda/i.test(status.message ?? '')) {
          throw new ComicError('GPU_OOM', status.message || 'GPU 显存不足，请降低分辨率或切换在线/ComfyUI 引擎', 507, false)
        }
        throw new ComicError('ENGINE_UNSUPPORTED', status.message || 'StoryDiffusion 推理失败', 502, false)
      }

      await new Promise((r) => setTimeout(r, 1500))
    }

    const ordered = input.pages
      .map((p) => fetched.get(p.index))
      .filter((r): r is ComicGeneratedPanelResult => Boolean(r))
    if (ordered.length !== input.pages.length) {
      throw new ComicError(
        'PLAN_INVALID',
        `StoryDiffusion 返回图片数量不完整（期望 ${input.pages.length} 张，实际收到 ${ordered.length} 张）`,
        502,
        false,
      )
    }
    return ordered
  }

  /** 单张一致性重绘：仅当 Worker 支持按 seed/anchorPlan 重建同一角色特征时执行，否则明确提示整组重绘。 */
  async regeneratePanel(input: {
    jobId: string
    panelIndex: number
    seed: number
    width: number
    height: number
    prompt: string
    negativePrompt: string
    stylePrompt: string
    anchorPlan: StoryDiffusionAnchorPlan
  }, signal?: AbortSignal): Promise<ComicGeneratedPanelResult> {
    const res = await fetch(`${this.base}/comic/regenerate`, {
      method: 'POST',
      headers: this.headers(true),
      body: JSON.stringify({
        ...input,
        modelId: this.modelId,
        mode: this.mode,
        lowVram: this.lowVram,
      }),
      signal,
    }).catch((err) => {
      throw new ComicError('CONFIG_MISSING', `无法连接 StoryDiffusion Worker：${err instanceof Error ? err.message : String(err)}`, 502, false)
    })

    if (res.status === 409 || res.status === 501) {
      const errJson = (await res.json().catch(() => null)) as { error?: string } | null
      throw new ComicError(
        'ENGINE_UNSUPPORTED',
        errJson?.error || '当前 StoryDiffusion 角色锚点缓存不可恢复，无法保证单张一致性重绘；请改为「整组重新生成」（系统不会拿普通独立生图冒充 StoryDiffusion 一致性重绘）。',
        409,
        false,
      )
    }
    if (!res.ok) {
      const errJson = (await res.json().catch(() => null)) as { error?: string } | null
      throw new ComicError('ENGINE_UNSUPPORTED', errJson?.error || `StoryDiffusion 单张重绘失败（HTTP ${res.status}）`, res.status, false)
    }
    const contentType = res.headers.get('content-type') || 'image/png'
    const data = Buffer.from(await res.arrayBuffer())
    return { panelIndex: input.panelIndex, data, mimeType: contentType, seed: input.seed }
  }

  private async cancelWorkerJob(workerJobId: string): Promise<void> {
    try {
      await fetch(`${this.base}/tasks/${encodeURIComponent(workerJobId)}/cancel`, {
        method: 'POST',
        headers: this.headers(),
        signal: AbortSignal.timeout(4000),
      })
    } catch {
      // best-effort cancel notification
    }
  }
}
