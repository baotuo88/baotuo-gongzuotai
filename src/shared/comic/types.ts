/**
 * 手绘漫画（Comic Studio）共享领域类型契约。
 * Host 与 Client 共用，不含任何运行环境依赖。
 */

export type SourceBlockType = 'text' | 'image'
export type SourceImagePurpose = 'content' | 'style' | 'character'

export interface SourceBlock {
  id: string
  type: SourceBlockType
  order: number
  text?: string
  assetId?: string
  purpose?: SourceImagePurpose
  alt?: string
  sourceUrl?: string
  name?: string
  mimeType?: string
}

export type ComicAspectRatio = '1:1' | '3:4' | '9:16' | '16:9'
export type ComicRewriteMode = 'auto' | 'faithful' | 'viral'
export type ComicCharacterMode = 'auto' | 'fixed'
export type ComicTextPlacement = 'none' | 'bottom' | 'bubble' | 'top'
export type ComicEngineKind = 'online' | 'comfyui' | 'storydiffusion'
export type ComicPublishPlatform = 'wechat' | 'xiaohongshu' | 'zhihu' | 'toutiao' | 'other'

export type ComicErrorCode =
  | 'CONFIG_MISSING'
  | 'VISION_UNSUPPORTED'
  | 'STYLE_INVALID'
  | 'WORKFLOW_INVALID'
  | 'GPU_OOM'
  | 'PROVIDER_AUTH'
  | 'RATE_LIMIT'
  | 'PROVIDER_TIMEOUT'
  | 'CANCELLED'
  | 'PLAN_INVALID'
  | 'ENGINE_UNSUPPORTED'

export type ComicStage =
  | 'idle'
  | 'analyzing'
  | 'planning'
  | 'awaiting_confirm'
  | 'generating'
  | 'composing'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type ComicProjectStatus =
  | 'draft'
  | 'queued'
  | 'running'
  | 'paused'
  | 'awaiting_confirm'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type ComicPanelStatus =
  | 'pending'
  | 'generating'
  | 'composing'
  | 'completed'
  | 'failed'
  | 'cancelled'

export interface BackendCapabilities {
  text: boolean
  vision: boolean
  textToImage: boolean
  imageToImage: boolean
  styleRef: boolean
  characterRef: boolean
  multiRef: boolean
  sequenceConsistency: boolean
  supportedRatios: ComicAspectRatio[]
  minPages: number
  maxPages: number
  note?: string
}

export interface ComicStylePrompts {
  positive: string
  negative: string
  character?: string
  composition?: string
  copywriting?: string
}

export interface ComicStyleDefaults {
  pageCount: number
  aspectRatio: ComicAspectRatio
  language: string
  dialogue: boolean
  characterConsistency: boolean
  textPlacement?: ComicTextPlacement
}

export interface ComicStyleDefinition {
  id: string
  schemaVersion: number
  name: string
  description: string
  category: string
  isBuiltin: boolean
  isFavorite?: boolean
  previewAssetId?: string | null
  /** 内置风格的原创矢量示意缩略图（明确标示为风格示意色板，非模型实测出图）。 */
  previewSvg?: string
  colors?: string
  lines?: string
  characterProportion?: string
  forbidden?: string
  referenceImages: string[]
  referenceAssetIds?: string[]
  prompts: ComicStylePrompts
  defaults: ComicStyleDefaults
  workflowId?: string | null
  createdAt?: string
  updatedAt?: string
}

export interface ComicStyleSelection {
  mode: 'builtin' | 'saved' | 'custom'
  styleId?: string
  description?: string
  positivePrompt?: string
  negativePrompt?: string
  characterNote?: string
  compositionNote?: string
  copywritingNote?: string
  colors?: string
  lines?: string
  characterProportion?: string
  forbidden?: string
  referenceAssetIds?: string[]
  workflowId?: string | null
}

export interface ComicCharacter {
  id: string
  name: string
  description: string
  referenceAssetIds: string[]
}

export interface ComicCharacterPreset {
  id: string
  name: string
  description: string
  referenceAssetIds: string[]
  tags: string[]
  createdAt: string
  updatedAt: string
}

export interface ComicDialogue {
  speakerId: string
  text: string
}

export interface ComicStoryboardPage {
  index: number
  scene: string
  caption: string
  dialogues: ComicDialogue[]
  imagePrompt: string
  negativePrompt: string
  characterIds: string[]
}

export interface ComicStoryboard {
  title: string
  description: string
  tags: string[]
  characters: ComicCharacter[]
  pages: ComicStoryboardPage[]
}

export interface ComicVisionAnalysis {
  theme: string
  visibleCharacters: string[]
  ocrText: string
  plotSummary: string
  uncertainties: string[]
  source: 'vision-model' | 'manual' | 'ocr-fallback'
  userEdited?: boolean
}

export interface ComicProjectSettings {
  pageCount: number | 'auto'
  resolvedPageCount: number
  aspectRatio: ComicAspectRatio
  rewriteMode: ComicRewriteMode
  dialogue: boolean
  textPlacement: ComicTextPlacement
  generateCopywriting: boolean
  generateCover: boolean
  characterMode: ComicCharacterMode
  fixedCharacterIds?: string[]
  extraRequirement?: string
  platform: ComicPublishPlatform
  previewStoryboardOnly?: boolean
  textBackendId?: string
  textModel?: string
  visionBackendId?: string
  visionModel?: string
  imageBackendId?: string
  imageModel?: string
  engine: ComicEngineKind
  workflowId?: string | null
  storyDiffusionEndpoint?: string
  seed?: number | null
  steps?: number | null
  cfg?: number | null
  denoise?: number | null
  /** 仅保存非敏感的能力快照，不保存 API Key。 */
  capabilitySnapshot?: Partial<BackendCapabilities>
}

export interface ComicPanelVersion {
  version: number
  rawAssetId: string | null
  composedAssetId: string | null
  prompt: string
  seed: number | null
  createdAt: string
}

export interface ComicPanelRecord {
  id: string
  projectId: string
  panelIndex: number
  scene: string
  caption: string
  dialogues: ComicDialogue[]
  imagePrompt: string
  negativePrompt: string
  characterIds: string[]
  rawAssetId: string | null
  composedAssetId: string | null
  textPlacement: ComicTextPlacement
  history: ComicPanelVersion[]
  status: ComicPanelStatus
  errorCode: ComicErrorCode | null
  errorMessage: string | null
  attempt: number
  seed: number | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface ComicProjectRecord {
  id: string
  creationId: string | null
  title: string
  description: string
  tags: string[]
  sourceBlocks: SourceBlock[]
  visionAnalysis: ComicVisionAnalysis | null
  settings: ComicProjectSettings
  styleSnapshot: ComicStyleDefinition
  storyboard: ComicStoryboard | null
  status: ComicProjectStatus
  stage: ComicStage
  stageDetail: string
  errorCode: ComicErrorCode | null
  errorMessage: string | null
  taskId: string | null
  version: number
  panels: ComicPanelRecord[]
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface ComicEnqueueRequest {
  idempotencyKey?: string
  sourceBlocks: SourceBlock[]
  style: ComicStyleSelection
  pageCount?: number | 'auto'
  aspectRatio?: ComicAspectRatio
  rewriteMode?: ComicRewriteMode
  dialogue?: boolean
  textPlacement?: ComicTextPlacement
  generateCopywriting?: boolean
  generateCover?: boolean
  characterMode?: ComicCharacterMode
  fixedCharacterIds?: string[]
  extraRequirement?: string
  platform?: ComicPublishPlatform
  previewStoryboardOnly?: boolean
  manualImageNotes?: string
  textBackendId?: string
  textModel?: string
  visionBackendId?: string
  visionModel?: string
  imageBackendId?: string
  imageModel?: string
  engine?: ComicEngineKind
  workflowId?: string | null
  seed?: number
  steps?: number
  cfg?: number
  denoise?: number
}

export interface ComfyNodeInputRef {
  nodeId: string
  input: string
}

export interface ComfyWorkflowMapping {
  schemaVersion: number
  name?: string
  workflowId?: string
  capabilities: Array<'textToImage' | 'imageToImage' | 'styleRef' | 'characterRef' | 'multiRef'>
  inputs: {
    positivePrompt: ComfyNodeInputRef
    negativePrompt?: ComfyNodeInputRef
    width?: ComfyNodeInputRef
    height?: ComfyNodeInputRef
    seed?: ComfyNodeInputRef
    steps?: ComfyNodeInputRef
    cfg?: ComfyNodeInputRef
    denoise?: ComfyNodeInputRef
    referenceImage?: ComfyNodeInputRef
    styleImage?: ComfyNodeInputRef
    characterImage?: ComfyNodeInputRef
  }
  outputNodeIds: string[]
  note?: string
}

export interface ComicWorkflowRecord {
  id: string
  name: string
  purpose: 'textToImage' | 'imageToImage' | 'styleRef' | 'characterRef' | 'multiRef'
  backendId: string | null
  workflow: Record<string, unknown>
  mapping: ComfyWorkflowMapping
  capabilities: Array<'textToImage' | 'imageToImage' | 'styleRef' | 'characterRef' | 'multiRef'>
  enabled: boolean
  verified: boolean
  createdAt: string
  updatedAt: string
}

export interface StoryDiffusionConfig {
  endpoint: string
  hasToken?: boolean
  token?: string
  modelId: string
  mode: 'text-only' | 'photomaker'
  lowVram: boolean
  installDir?: string
  pythonPath?: string
}

export interface StoryDiffusionAnchorPlan {
  idLength: number
  anchorPrompts: string[]
  panelPrompts: string[]
  allPrompts: string[]
  /** 内部锚点数量（最终输出须剔除这些锚点，不计入用户所选张数）。 */
  anchorCount: number
  /** 每个用户分镜在 allPrompts 中的 0-based 索引。 */
  outputPanelIndices: number[]
  characterTags: Record<string, string>
}

export interface ComicExportOptions {
  projectId: string
  format: 'zip' | 'long-image' | 'grid-4' | 'xhs-pack'
  includeSourceImages?: boolean
  includeCharacterRefs?: boolean
  useRawImages?: boolean
}

export interface ComicExportResult {
  fileName: string
  relativePath: string
  sizeBytes: number
  format: ComicExportOptions['format']
  mimeType: string
}
