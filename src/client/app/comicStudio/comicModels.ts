import type { ComicEngineKind } from '../../../shared/comic/types'
import { backendToGroup, decodePick, encodePick, type ModelGroup } from '../GroupedModelPicker'
import type { Backend } from '../hostClient'

export const STORYDIFFUSION_GROUP_ID = '__storydiffusion__'
const LAST_COMIC_MODELS_KEY = 'paipiange:comic:lastModels:v1'

export interface ComicSavedModelPicks {
  textPick: string
  visionPick: string
  imagePick: string
  engine: ComicEngineKind
}

function isUsableTextBackend(b: Backend): boolean {
  if (b.kind !== 'llm-text') return false
  if (b.text?.baseUrl && b.text.hasApiKey === false) return false
  return Boolean(b.text?.model || b.text?.models?.length)
}

function isUsableImageBackend(b: Backend): boolean {
  if (b.kind === 'comfyui') return Boolean(b.comfyui?.server)
  if (b.kind === 'llm-image') {
    if (b.llm?.baseUrl && b.llm.hasApiKey === false) return false
    return Boolean(b.llm?.model || b.llm?.models?.length)
  }
  return false
}

function defaultModelForBackend(b: Backend): string {
  if (b.kind === 'llm-text') return b.text?.model || b.text?.models?.[0] || ''
  if (b.kind === 'comfyui') return b.comfyui?.checkpoint || b.comfyui?.server || '默认工作流'
  if (b.kind === 'llm-image') return b.llm?.model || b.llm?.models?.[0] || ''
  return ''
}

export function buildComicTextGroups(backends: readonly Backend[]): ModelGroup[] {
  return backends.filter((b) => b.kind === 'llm-text').map(backendToGroup)
}

/** 统一列出所有图片后端（在线图片 API + 本机/远程 ComfyUI + StoryDiffusion 连续漫画引擎），对齐童话书选择器体验。 */
export function buildComicImageGroups(
  backends: readonly Backend[],
  storyDiffusionModelId = 'SG161222/RealVisXL_V4.0',
): ModelGroup[] {
  const base = backends
    .filter((b) => b.kind === 'llm-image' || b.kind === 'comfyui')
    .map(backendToGroup)
  base.push({
    id: STORYDIFFUSION_GROUP_ID,
    label: 'StoryDiffusion 连续漫画',
    models: [storyDiffusionModelId.trim() || 'SG161222/RealVisXL_V4.0'],
    hint: '独立 Python 引擎（≥3张）',
  })
  return base
}

/** 根据用户选中的生图项自动推断对应引擎（不改变用户显式选择）。 */
export function inferEngineFromImagePick(
  imagePick: string,
  backends: readonly Backend[],
  fallback: ComicEngineKind = 'online',
): ComicEngineKind {
  const decoded = decodePick(imagePick)
  if (!decoded) return fallback
  if (decoded.groupId === STORYDIFFUSION_GROUP_ID) return 'storydiffusion'
  const backend = backends.find((b) => b.id === decoded.groupId)
  if (backend?.kind === 'comfyui') return 'comfyui'
  if (backend?.kind === 'llm-image') return 'online'
  return fallback
}

export function loadLastComicModelPicks(): Partial<ComicSavedModelPicks> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(LAST_COMIC_MODELS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Partial<ComicSavedModelPicks>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveLastComicModelPicks(picks: ComicSavedModelPicks): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(LAST_COMIC_MODELS_KEY, JSON.stringify(picks))
  } catch {
    // ignore storage unavailable
  }
}

/** 自动填充默认文字与生图模型：恢复上次有效选择，跳过缺 API Key 的直连后端，与童话书一致。 */
export function resolveComicDefaultPicks(
  backends: readonly Backend[],
  prefs?: Record<string, unknown>,
  storyDiffusionModelId = 'SG161222/RealVisXL_V4.0',
): ComicSavedModelPicks {
  const local = loadLastComicModelPicks()
  const textBackends = backends.filter((b) => b.kind === 'llm-text')
  const imageBackends = backends.filter((b) => b.kind === 'llm-image' || b.kind === 'comfyui')

  const prefTextPick =
    typeof prefs?.textBackendId === 'string' && prefs.textBackendId && typeof prefs.textModel === 'string' && prefs.textModel
      ? encodePick(prefs.textBackendId, prefs.textModel)
      : ''
  const prefVisionPick =
    typeof prefs?.visionBackendId === 'string' && prefs.visionBackendId && typeof prefs.visionModel === 'string' && prefs.visionModel
      ? encodePick(prefs.visionBackendId, prefs.visionModel)
      : ''
  const prefImagePick =
    prefs?.engine === 'storydiffusion'
      ? encodePick(STORYDIFFUSION_GROUP_ID, storyDiffusionModelId)
      : (typeof prefs?.imageBackendId === 'string' && prefs.imageBackendId && typeof prefs.imageModel === 'string' && prefs.imageModel
        ? encodePick(prefs.imageBackendId, prefs.imageModel)
        : '')

  const pickValidText = (candidate: string): string => {
    const d = decodePick(candidate)
    if (!d) return ''
    const found = textBackends.find((b) => b.id === d.groupId && isUsableTextBackend(b))
    return found ? candidate : ''
  }

  let textPick = pickValidText(local.textPick ?? '') || pickValidText(prefTextPick)
  if (!textPick) {
    const fallbackText = textBackends.find(isUsableTextBackend) ?? textBackends[0]
    if (fallbackText) {
      const m = defaultModelForBackend(fallbackText)
      if (m) textPick = encodePick(fallbackText.id, m)
    }
  }

  const visionPick = pickValidText(local.visionPick ?? '') || pickValidText(prefVisionPick)

  const pickValidImage = (candidate: string): string => {
    const d = decodePick(candidate)
    if (!d) return ''
    if (d.groupId === STORYDIFFUSION_GROUP_ID) return candidate
    const found = imageBackends.find((b) => b.id === d.groupId && isUsableImageBackend(b))
    return found ? candidate : ''
  }

  let imagePick = pickValidImage(local.imagePick ?? '') || pickValidImage(prefImagePick)
  if (!imagePick) {
    const usableImage =
      imageBackends.find((b) => b.kind === 'comfyui' && isUsableImageBackend(b)) ??
      imageBackends.find(isUsableImageBackend) ??
      imageBackends[0]
    if (usableImage) {
      const m = defaultModelForBackend(usableImage)
      if (m) imagePick = encodePick(usableImage.id, m)
    }
  }

  const engine = inferEngineFromImagePick(imagePick, backends, 'online')
  return { textPick, visionPick, imagePick, engine }
}

/** 检查已选文字/生图后端是否缺少 API Key，给出与童话书一致的明确 401 预警。 */
export function getComicMissingKeyWarning(
  backends: readonly Backend[],
  textPick: string,
  imagePick: string,
): string {
  const tDecoded = decodePick(textPick)
  const iDecoded = decodePick(imagePick)
  const textBackend = tDecoded ? backends.find((b) => b.id === tDecoded.groupId) : undefined
  const imageBackend = iDecoded ? backends.find((b) => b.id === iDecoded.groupId) : undefined

  if (textBackend?.text?.baseUrl && textBackend.text.hasApiKey === false) {
    return `所选文字后端「${textBackend.name}」未填写 API Key，策划分镜可能会报 401，请切换其他文字模型或去设置中心补填。`
  }
  if (imageBackend?.llm?.baseUrl && imageBackend.llm.hasApiKey === false) {
    return `所选图片后端「${imageBackend.name}」未填写 API Key，生图可能会报 401，请切换本机 ComfyUI 或其他生图模型。`
  }
  return ''
}
