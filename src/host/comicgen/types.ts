import type {
  ComicCharacter,
  ComicEngineKind,
  ComicErrorCode,
  ComicStoryboardPage,
  ComicStyleDefinition,
  StoryDiffusionAnchorPlan,
} from '../../shared/comic/types'

export class ComicError extends Error {
  constructor(
    readonly code: ComicErrorCode,
    message: string,
    readonly status = 400,
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'ComicError'
  }
}

export interface ComicPanelGenerationInput {
  projectId: string
  panelIndex: number
  prompt: string
  negativePrompt: string
  width: number
  height: number
  seed?: number
  steps?: number
  cfg?: number
  denoise?: number
  referenceDataUrls?: string[]
  styleRefDataUrl?: string
  characterRefDataUrl?: string
  existingPromptId?: string
  onPromptSubmitted?: (promptId: string) => void
}

export interface ComicGeneratedPanelResult {
  panelIndex: number
  data: Buffer
  mimeType: string
  seed: number | null
  meta?: Record<string, unknown>
}

export interface ComicBatchGenerationInput {
  jobId: string
  projectId: string
  width: number
  height: number
  seed: number
  style: ComicStyleDefinition
  characters: ComicCharacter[]
  pages: ComicStoryboardPage[]
  anchorPlan: StoryDiffusionAnchorPlan
  onPanelDone?: (result: ComicGeneratedPanelResult) => void
  onStage?: (detail: string) => void
}

export interface ComicImageProvider {
  readonly kind: ComicEngineKind
  /** 逐张生成（在线 API 与 ComfyUI 使用）。 */
  generatePanel?(input: ComicPanelGenerationInput, signal?: AbortSignal): Promise<ComicGeneratedPanelResult>
  /** 批次一致性生成（StoryDiffusion 专用）。 */
  generateBatch?(input: ComicBatchGenerationInput, signal?: AbortSignal): Promise<ComicGeneratedPanelResult[]>
}
