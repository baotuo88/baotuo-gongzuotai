import type { StorybookDerivedStatus, StorybookDetail, StorybookImageStatus, StorybookSettings } from '../../../shared/storybook/types'
import type { Backend } from '../hostClient'
import { HostError } from '../hostClient/client'

const LAST_MODELS_KEY = 'paipiange:storybook:lastModels:v2'

export interface SavedModelPicks {
  textBackendId: string
  textModel: string
  imageBackendId: string
  imageModel: string
}

export function loadLastModelPicks(): Partial<SavedModelPicks> {
  try {
    const raw = localStorage.getItem(LAST_MODELS_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Partial<SavedModelPicks>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveLastModelPicks(settings: Pick<StorybookSettings, 'textBackendId' | 'textModel' | 'imageBackendId' | 'imageModel'>): void {
  try {
    const payload: SavedModelPicks = {
      textBackendId: settings.textBackendId,
      textModel: settings.textModel,
      imageBackendId: settings.imageBackendId,
      imageModel: settings.imageModel,
    }
    localStorage.setItem(LAST_MODELS_KEY, JSON.stringify(payload))
  } catch { /* ignore storage unavailable */ }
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

/** Auto-fill default text/image models: skip keyless direct backends, prefer local ComfyUI for images by default. */
export function resolveDefaultModels(backends: readonly Backend[]): SavedModelPicks {
  const saved = loadLastModelPicks()
  const textBackends = backends.filter((b) => b.kind === 'llm-text')
  const imageBackends = backends.filter((b) => b.kind === 'llm-image' || b.kind === 'comfyui')

  const savedText = textBackends.find((b) => b.id === saved.textBackendId && isUsableTextBackend(b))
  const pickTextBackend = savedText ?? textBackends.find(isUsableTextBackend) ?? textBackends[0]
  const pickTextModel = pickTextBackend
    ? (savedText && saved.textModel ? saved.textModel : (pickTextBackend.text?.model || pickTextBackend.text?.models?.[0] || ''))
    : ''

  const savedImage = imageBackends.find((b) => b.id === saved.imageBackendId && isUsableImageBackend(b))
  const localComfy = imageBackends.find((b) => b.kind === 'comfyui' && isUsableImageBackend(b))
  const pickImageBackend = savedImage ?? localComfy ?? imageBackends.find(isUsableImageBackend) ?? imageBackends[0]
  const pickImageModel = pickImageBackend
    ? (savedImage && saved.imageModel
      ? saved.imageModel
      : (pickImageBackend.kind === 'comfyui'
        ? (pickImageBackend.comfyui?.checkpoint || pickImageBackend.comfyui?.server || '默认工作流')
        : (pickImageBackend.llm?.model || pickImageBackend.llm?.models?.[0] || '')))
    : ''

  return {
    textBackendId: pickTextBackend?.id ?? '',
    textModel: pickTextModel,
    imageBackendId: pickImageBackend?.id ?? '',
    imageModel: pickImageModel,
  }
}

export type StorybookWizardStep = 1 | 2 | 3 | 4

export function deriveWizardStep(detail: StorybookDetail): StorybookWizardStep {
  const { book, character, pages, progress } = detail
  if (!character.lockedAt) return 1
  if (!pages.length || book.confirmedPlanRevision !== book.planRevision) return 2
  if (progress.total > 0 && progress.success >= progress.total && progress.active === 0 && progress.failed === 0 && progress.stale === 0) return 4
  return 3
}

export const imageStatusLabels: Record<StorybookImageStatus, string> = {
  idle: '待生成', queued: '排队中', running: '生成中', paused: '已暂停', success: '已完成', failed: '失败', cancelled: '已取消', stale: '旧版本 · 待重绘',
}
export const derivedStatusLabels: Record<StorybookDerivedStatus, string> = {
  empty: '待规划',
  editing: '编辑中',
  generating: '生成中',
  partial_failure: '部分失败',
  ready: '已完本',
  deleted: '回收站',
}
export const activeTask = (status: string) => status === 'queued' || status === 'running' || status === 'paused'
export const settingsEqual = (a: StorybookSettings, b: StorybookSettings) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof StorybookSettings>
  return [...keys].every((key) => a[key] === b[key])
}
export function selectedPage(detail: StorybookDetail, pageId: string | null) {
  return detail.pages.find(page => page.bookId === detail.book.id && page.id === pageId)
    ?? detail.pages.filter(page => page.bookId === detail.book.id).sort((a, b) => a.pageNo - b.pageNo)[0]
}
export function generationBlock(detail: StorybookDetail, action: 'character' | 'plan' | 'illustration' | 'verify'): string | null {
  const { book, character, imageCapability, tasks } = detail
  const s = book.settings
  if (!book.consent?.guardian) return '请先确认监护人或合法授权并保存授权。'
  if (action === 'plan') {
    if (!character.lockedAt) return '先确认并锁定角色，再生成故事（低一致性模式也需要确认角色）。'
    if (!s.textBackendId || !s.textModel) return '请选择文字模型。'
    if (!book.consent.text) return '请先同意文字模型处理虚构昵称与故事设定。'
  } else {
    if (!s.imageBackendId || !s.imageModel) return '请选择图片模型。'
    if (!book.consent.image) return '请先同意图片模型处理角色设定及角色图。'
    if (action === 'character' && character.lockedAt) return '角色已锁定；修改前请显式解锁。'
    if (action === 'character' && character.sourceAssetId && !book.consent.photo) return '原照外传尚未授权；请授权或移除原照。'
    if (action === 'verify' && (character.lockedAt || !character.referenceAssetId)) return '需有未锁定的角色图才能验证参考图能力。'
    if (action === 'illustration') {
      if (!character.lockedAt || !character.referenceAssetId) return '请先确认并锁定角色图。'
      if (book.planRevision === 0 || book.confirmedPlanRevision !== book.planRevision) return '请审核并确认当前分镜。'
      if (s.consistency === 'reference' && (!imageCapability.supported || !imageCapability.verified)) return '参考图能力尚未验证；请在角色区实际验证，或明确选择低一致性模式。'
    }
  }
  if (action !== 'illustration' && tasks.some(task => activeTask(task.status))) return '请等待当前任务结束，或在底部取消任务。'
  return null
}
export function estimateImages(count: number, unitPrice: number | null): string {
  return unitPrice !== null && Number.isFinite(unitPrice) && unitPrice >= 0
    ? `${count} 张 · 约 ¥${(count * unitPrice).toFixed(2)}（按自填单价）`
    : `${count} 张 · 价格未知`
}
export function storybookError(cause: unknown): string {
  if (cause instanceof SyntaxError) return '未收到有效的服务响应。请确认独立服务正在运行后重试。'
  if (cause instanceof HostError) {
    if (cause.status === 409) return `版本或状态冲突：${cause.message}。请刷新后核对；未保存编辑仍保留，不会自动覆盖。`
    if (cause.status === 0 || cause.status === 503) return '服务不可用，无法保存或生成。请确认拍片哥工作台服务正在运行后重试；童话书不保存到浏览器。'
    if (cause.status === 404) return '作品不存在、已隐藏，或 Host 尚未安装童话书接口。请返回作品库检查。'
  }
  return cause instanceof Error ? cause.message : '操作失败，请重试。'
}
export function validateUploadMeta(file: { type: string; size: number }, width: number, height: number): void {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('仅支持 PNG、JPEG 或 WebP；不支持 SVG/GIF。')
  if (file.size <= 0 || file.size > 10 * 1024 * 1024) throw new Error('图片须非空且不超过 10MB。')
  if (width < 1 || height < 1 || width > 4096 || height > 4096) throw new Error('图片无法解码，或长边超过 4096px。请先缩小图片。')
}
export async function readStorybookUpload(file: File): Promise<string> {
  validateUploadMeta(file, 1, 1)
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch(() => { throw new Error('图片无法解码，请选择有效图片。') })
    validateUploadMeta(file, image.naturalWidth, image.naturalHeight)
  } finally { URL.revokeObjectURL(url) }
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('图片读取失败。'))
    reader.readAsDataURL(file)
  })
}
