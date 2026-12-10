import type {
  BackendCapabilities,
  ComicCharacterPreset,
  ComicDialogue,
  ComicEngineKind,
  ComicEnqueueRequest,
  ComicExportOptions,
  ComicExportResult,
  ComicPanelRecord,
  ComicProjectRecord,
  ComicStoryboard,
  ComicStyleDefinition,
  ComicTextPlacement,
  ComicWorkflowRecord,
  StoryDiffusionConfig,
} from '../../../shared/comic/types'
import { apiFetch, BASE, HostError } from './client'
import type { TaskRecord } from './types'

export interface ComicCapabilitiesResponse {
  capabilities: BackendCapabilities
  recommendedEngine: ComicEngineKind
  storyDiffusion: StoryDiffusionConfig
  prefs: Record<string, unknown>
}

export interface ComicStyleAnalyzeResult {
  name: string
  description: string
  colors: string
  lines: string
  characterProportion: string
  composition: string
  forbidden: string
  prompts: {
    positive: string
    negative: string
    character: string
    composition: string
    copywriting: string
  }
  usedVision: boolean
  notice?: string
}

export interface ComicLocalEnvInfo {
  platform: string
  totalRamBytes: number
  freeRamBytes: number
  diskFreeBytes: number | null
  gpu: {
    available: boolean
    name: string | null
    vramBytes: number | null
    driver: string | null
    tier: 'recommended' | 'experimental-16gb' | 'unsupported'
  }
  python: {
    available: boolean
    version: string | null
    executable: string | null
  }
}

export async function getComicCapabilities(params?: {
  engine?: ComicEngineKind
  textBackendId?: string
  visionBackendId?: string
  imageBackendId?: string
  workflowId?: string
}): Promise<ComicCapabilitiesResponse> {
  const qs = new URLSearchParams()
  if (params?.engine) qs.set('engine', params.engine)
  if (params?.textBackendId) qs.set('textBackendId', params.textBackendId)
  if (params?.visionBackendId) qs.set('visionBackendId', params.visionBackendId)
  if (params?.imageBackendId) qs.set('imageBackendId', params.imageBackendId)
  if (params?.workflowId) qs.set('workflowId', params.workflowId)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return apiFetch<ComicCapabilitiesResponse>(`.comic.capabilities${suffix}`)
}

export async function uploadComicImage(
  file: Blob,
  name: string,
  purpose: 'content' | 'style' | 'character' = 'content',
): Promise<{ id: string; name: string; mimeType: string; sizeBytes: number; width: number | null; height: number | null }> {
  const response = await fetch(`${BASE}.comic.upload?purpose=${encodeURIComponent(purpose)}`, {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'image/png',
      'X-File-Name': encodeURIComponent(name || `comic-${Date.now()}.png`),
    },
    body: file,
  })
  if (!response.ok) {
    const err = (await response.json().catch(() => null)) as { error?: string } | null
    throw new HostError(err?.error ?? `图片上传失败 (HTTP ${response.status})`, response.status)
  }
  const data = (await response.json()) as {
    asset: { id: string; name: string; mimeType: string; sizeBytes: number; width: number | null; height: number | null }
  }
  return data.asset
}

export async function enqueueComic(
  req: ComicEnqueueRequest,
): Promise<{ projectId: string; taskId: string; project: ComicProjectRecord; task: TaskRecord }> {
  return apiFetch(`.comic.enqueue`, { method: 'POST', body: JSON.stringify(req) })
}

export async function startComicRendering(
  projectId: string,
): Promise<{ projectId: string; taskId: string; project: ComicProjectRecord; task: TaskRecord }> {
  return apiFetch(`.comic.start`, { method: 'POST', body: JSON.stringify({ projectId }) })
}

export async function getComicProject(
  id: string,
): Promise<{ project: ComicProjectRecord; task: TaskRecord | null }> {
  return apiFetch(`.comic.project?id=${encodeURIComponent(id)}`)
}

export async function listComicProjects(params?: { limit?: number; offset?: number; query?: string }): Promise<ComicProjectRecord[]> {
  const qs = new URLSearchParams()
  if (params?.limit) qs.set('limit', String(params.limit))
  if (params?.offset) qs.set('offset', String(params.offset))
  if (params?.query) qs.set('query', params.query)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const data = await apiFetch<{ projects: ComicProjectRecord[] }>(`.comic.projects${suffix}`)
  return data.projects
}

export async function patchComicProject(patch: {
  id: string
  version?: number
  title?: string
  description?: string
  tags?: string[]
  storyboard?: ComicStoryboard
  reorderPanelIds?: string[]
  restorePanel?: { panelIndex: number; version: number }
}): Promise<ComicProjectRecord> {
  const data = await apiFetch<{ project: ComicProjectRecord }>(`.comic.project`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
  return data.project
}

export async function deleteComicProject(id: string): Promise<{ ok: boolean; cleanedAssets: number }> {
  return apiFetch(`.comic.project?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function regenerateComic(input: {
  projectId: string
  scope: 'panel' | 'all'
  panelIndex?: number
  seed?: number
  promptOverride?: string
}): Promise<{ project: ComicProjectRecord; task: TaskRecord }> {
  return apiFetch(`.comic.regenerate`, { method: 'POST', body: JSON.stringify(input) })
}

export async function composeComicPanel(input: {
  projectId: string
  panelIndex: number
  caption?: string
  dialogues?: ComicDialogue[]
  placement?: ComicTextPlacement
}): Promise<{ panel: ComicPanelRecord; warning?: string }> {
  return apiFetch(`.comic.compose`, { method: 'POST', body: JSON.stringify(input) })
}

export async function listComicStyles(query?: string): Promise<{ builtin: ComicStyleDefinition[]; saved: ComicStyleDefinition[] }> {
  const suffix = query?.trim() ? `?query=${encodeURIComponent(query.trim())}` : ''
  return apiFetch(`.comic.styles${suffix}`)
}

export async function createComicStyle(style: Record<string, unknown>): Promise<ComicStyleDefinition> {
  const data = await apiFetch<{ style: ComicStyleDefinition }>(`.comic.style`, {
    method: 'POST',
    body: JSON.stringify(style),
  })
  return data.style
}

export async function updateComicStyle(id: string, patch: Record<string, unknown>): Promise<ComicStyleDefinition> {
  const data = await apiFetch<{ style: ComicStyleDefinition }>(`.comic.style?id=${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ id, ...patch }),
  })
  return data.style
}

export async function deleteComicStyle(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`.comic.style?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function duplicateComicStyle(sourceId: string, name?: string): Promise<ComicStyleDefinition> {
  const data = await apiFetch<{ style: ComicStyleDefinition }>(`.comic.style.duplicate`, {
    method: 'POST',
    body: JSON.stringify({ sourceId, name }),
  })
  return data.style
}

export async function analyzeComicStyleApi(input: {
  description?: string
  referenceAssetIds?: string[]
  textBackendId?: string
  textModel?: string
  visionBackendId?: string
  visionModel?: string
}): Promise<ComicStyleAnalyzeResult> {
  const data = await apiFetch<{ analysis: ComicStyleAnalyzeResult }>(`.comic.style.analyze`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.analysis
}

export async function previewComicStyleImport(input: {
  format: 'md' | 'txt' | 'json' | 'zip'
  textContent?: string
  zipBase64?: string
}): Promise<{
  preview: { format: string; style: Omit<ComicStyleDefinition, 'id' | 'isBuiltin'>; warnings: string[]; referenceCount: number }
  conflictStyleId: string | null
  conflictStyleName: string | null
}> {
  return apiFetch(`.comic.style.import`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'preview', ...input }),
  })
}

export async function confirmComicStyleImport(input: {
  format: 'md' | 'txt' | 'json' | 'zip'
  textContent?: string
  zipBase64?: string
  overrideStyle?: Record<string, unknown>
  conflictStrategy?: 'save-as-new' | 'overwrite'
}): Promise<{ style: ComicStyleDefinition; warnings: string[] }> {
  return apiFetch(`.comic.style.import`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'confirm', ...input }),
  })
}

export function comicBuiltinStyleCoverUrl(id: string): string {
  return `${BASE}.comic.style.cover?id=${encodeURIComponent(id)}`
}

export function comicStyleExportUrl(id: string): string {
  return `${BASE}.comic.style.export?id=${encodeURIComponent(id)}`
}

export async function listComicWorkflows(backendId?: string): Promise<ComicWorkflowRecord[]> {
  const suffix = backendId ? `?backendId=${encodeURIComponent(backendId)}` : ''
  const data = await apiFetch<{ workflows: ComicWorkflowRecord[] }>(`.comic.workflows${suffix}`)
  return data.workflows
}

export async function saveComicWorkflow(input: Record<string, unknown>): Promise<ComicWorkflowRecord> {
  const data = await apiFetch<{ workflow: ComicWorkflowRecord }>(`.comic.workflow`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.workflow
}

export async function deleteComicWorkflow(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`.comic.workflow?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function listComicCharacters(): Promise<ComicCharacterPreset[]> {
  const data = await apiFetch<{ characters: ComicCharacterPreset[] }>(`.comic.characters`)
  return data.characters
}

export async function saveComicCharacter(input: {
  id?: string
  name: string
  description: string
  referenceAssetIds?: string[]
  tags?: string[]
}): Promise<ComicCharacterPreset> {
  const data = await apiFetch<{ character: ComicCharacterPreset }>(`.comic.character`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.character
}

export async function deleteComicCharacter(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`.comic.character?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function getStoryDiffusionConfig(): Promise<StoryDiffusionConfig> {
  const data = await apiFetch<{ config: StoryDiffusionConfig }>(`.comic.storydiffusion`)
  return data.config
}

export async function saveStoryDiffusionConfig(patch: Partial<StoryDiffusionConfig>): Promise<StoryDiffusionConfig> {
  const data = await apiFetch<{ config: StoryDiffusionConfig }>(`.comic.storydiffusion`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
  return data.config
}

export async function testComicEngine(input: {
  engine: ComicEngineKind
  backendId?: string
  workflowId?: string
  storyDiffusion?: { endpoint?: string; token?: string }
}): Promise<{ ok: boolean; engine: ComicEngineKind; message: string; details?: Record<string, unknown> }> {
  return apiFetch(`.comic.engine.test`, { method: 'POST', body: JSON.stringify(input) })
}

export async function getComicLocalEnv(): Promise<ComicLocalEnvInfo> {
  const data = await apiFetch<{ env: ComicLocalEnvInfo }>(`.comic.engine.env`)
  return data.env
}

export async function exportComicProject(options: ComicExportOptions): Promise<ComicExportResult> {
  const data = await apiFetch<{ export: ComicExportResult }>(`.comic.project.export`, {
    method: 'POST',
    body: JSON.stringify(options),
  })
  return data.export
}

export function comicExportDownloadUrl(relativePath: string): string {
  return `${BASE}.comic.project.export.download?path=${encodeURIComponent(relativePath)}`
}

export async function syncComicToWechat(input: {
  projectId: string
  author?: string
  digest?: string
}): Promise<{ mediaId: string; imageCount: number }> {
  return apiFetch(`.comic.wechat`, { method: 'POST', body: JSON.stringify(input) })
}

export async function enqueueComicBatch(input: {
  items: Array<{ title?: string; text: string; styleId?: string }>
  baseRequest: Omit<ComicEnqueueRequest, 'sourceBlocks' | 'idempotencyKey'>
}): Promise<{ created: Array<{ projectId: string; taskId: string; title: string }> }> {
  return apiFetch(`.comic.batch`, { method: 'POST', body: JSON.stringify(input) })
}

export async function importComicProjectJson(projectJson: unknown): Promise<ComicProjectRecord> {
  const data = await apiFetch<{ project: ComicProjectRecord }>(`.comic.project.import`, {
    method: 'POST',
    body: JSON.stringify(projectJson),
  })
  return data.project
}
