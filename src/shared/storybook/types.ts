export type StorybookOperation = 'character' | 'plan' | 'illustration' | 'translation' | 'narration'
export type StorybookLanguage = 'zh-CN' | 'en-US'
export type StorybookDisplayLanguage = 'zh-CN' | 'en-US' | 'bilingual'
export type StorybookImageStatus = 'idle' | 'queued' | 'running' | 'paused' | 'success' | 'failed' | 'cancelled' | 'stale'
export type StorybookLayoutId = 'portrait-4x5' | 'square'
export type StorybookViewMode = 'single' | 'spread'
export type StorybookDerivedStatus = 'empty' | 'editing' | 'generating' | 'partial_failure' | 'ready' | 'deleted'
export type StorybookSort = 'updated_desc' | 'updated_asc' | 'created_desc' | 'title_asc'
export type StorybookExportFormat = 'pdf' | 'html' | 'zip' | 'markdown'
export type StorybookExportVariant = 'full' | 'images' | 'rendered-images'

export interface StorybookSettings {
  protagonistName: string
  description: string
  ageBand: string
  theme: string
  customTheme: string
  style: string
  requestedPages: number
  textBackendId: string
  textModel: string
  imageBackendId: string
  imageModel: string
  consistency: 'reference' | 'text-only'
  imageUnitPrice: number | null
  pageLayout?: StorybookLayoutId
  viewMode?: StorybookViewMode
}

export interface StorybookConsent {
  guardian: boolean
  text: boolean
  image: boolean
  photo: boolean
  textConfigKey: string
  imageConfigKey: string
}

export interface StoryBible {
  style: string
  palette: string[]
  characters: Array<{ id: string; name: string; appearance: string }>
  continuityRules: string[]
}

export interface StoryPlanPage {
  pageNo: number
  title: string
  text: string
  visualBrief: string
  characterIds: string[]
  scene: string
  composition: string
}

export interface StoryPlan {
  schemaVersion: 1
  title: string
  summary: string
  storyBible: StoryBible
  cover: StoryPlanPage
  pages: StoryPlanPage[]
}

export interface StorybookRecord {
  id: string
  title: string
  settings: StorybookSettings
  consent: StorybookConsent | null
  storyBible: StoryBible | null
  revision: number
  planRevision: number
  desiredPlanVersion: number
  confirmedPlanRevision: number
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface StorybookCharacter {
  id: string
  bookId: string
  description: string
  sourceAssetId: string | null
  referenceAssetId: string | null
  referenceVersion: number
  desiredVersion: number
  lockedAt: string | null
}

export interface StorybookPageRecord extends StoryPlanPage {
  id: string
  bookId: string
  pageType: 'cover' | 'story'
  prompt: string
  imageAssetId: string | null
  imageRevision: number
  textRevision: number
  desiredImageVersion: number
  generatedCharacterVersion: number | null
  imageStatus: StorybookImageStatus
  lastError: string | null
}

export interface StorybookTaskLink {
  taskId: string
  bookId: string
  pageId: string | null
  characterId: string | null
  operation: StorybookOperation
  inputRevision: number
  targetVersion: number
  planRevision: number
  characterVersion: number
  appliedAt: string | null
}

export interface StorybookTaskSummary {
  id: string
  operation: StorybookOperation
  pageId: string | null
  status: string
  attempt: number
  retryCount: number
  errorMessage: string | null
  createdAt: string
}

export interface StorybookLibraryItem extends StorybookRecord {
  coverAssetId: string | null
  pageCount: number
  successCount: number
  activeCount: number
  failedCount: number
  staleCount: number
  derivedStatus: StorybookDerivedStatus
}

export interface StorybookPagePatch {
  title?: string
  text?: string
  visualBrief?: string
  prompt?: string
  markImageStale?: boolean
}

export interface StorybookPageRevision {
  id: string
  bookId: string
  pageId: string
  revisionNo: number
  title: string
  text: string
  visualBrief: string
  prompt: string
  imageAssetId: string | null
  characterVersion: number | null
  createdAt: string
}

export interface StorybookExportRecord {
  id: string
  bookId: string
  format: StorybookExportFormat
  variant: StorybookExportVariant
  fileName: string
  relativePath: string
  sizeBytes: number
  bookRevision: number
  status: 'running' | 'success' | 'failed'
  errorMessage: string | null
  missingPages: number[]
  createdAt: string
}

export interface StorybookPageTranslation {
  pageId: string
  language: StorybookLanguage
  sourceTextRevision: number
  title: string
  text: string
  translationRevision: number
  status: StorybookImageStatus
  taskId: string | null
  lastError: string | null
  updatedAt: string
}

export interface StorybookPageAudio {
  pageId: string
  language: StorybookLanguage
  voiceKey: string
  sourceTextRevision: number
  audioAssetId: string | null
  durationMs: number
  status: StorybookImageStatus
  taskId: string | null
  lastError: string | null
  updatedAt: string
}

export interface StorybookTtsVoice {
  id: string
  providerId: string
  language: StorybookLanguage
  label: string
  isLocal: boolean
  available: boolean
}

export interface StorybookTtsEngineStatus {
  id: string
  label: string
  isLocal: boolean
  available: boolean
  hint: string
  voices: StorybookTtsVoice[]
}

export interface StorybookReaderProgress {
  pageNo: number
  language: StorybookDisplayLanguage
  mode: StorybookViewMode
  updatedAt: string
}

export interface StorybookReaderPayload {
  book: StorybookRecord
  pages: StorybookPageRecord[]
  translations: StorybookPageTranslation[]
  audio: StorybookPageAudio[]
  progress: StorybookReaderProgress | null
}

export interface StorybookDetail {
  book: StorybookRecord
  character: StorybookCharacter
  pages: StorybookPageRecord[]
  tasks: StorybookTaskSummary[]
  progress: { total: number; success: number; failed: number; active: number; stale: number }
  imageCapability: { supported: boolean; verified: boolean; reason: string }
  derivedStatus: StorybookDerivedStatus
  exports?: StorybookExportRecord[]
  translations?: StorybookPageTranslation[]
  audio?: StorybookPageAudio[]
  readerProgress?: StorybookReaderProgress | null
}

export class StorybookError extends Error {
  constructor(message: string, readonly status = 400, readonly code = 'storybook_invalid') {
    super(message)
    this.name = 'StorybookError'
  }
}
