/**
 * 提示词库数据层：把打包进前端的两个数据集（prompts.json / gpt-image-2.json）
 * 归一化为统一目录，并提供搜索、分类、图片 URL 解析等纯函数。
 * 数据集由 scripts/sync-prompt-library.mjs 同步，见 datasets/manifest.json。
 */

export type PromptCollection = 'prompts' | 'gpt-image-2'

/** 原始数据集记录：只强制 title/prompts，其余字段在归一化时按需读取。 */
export interface RawPromptRecord {
  id: number | string
  title: string
  prompts: string[]
  [key: string]: unknown
}

export interface RawPromptDataset {
  items: RawPromptRecord[]
  [key: string]: unknown
}

export interface PromptSource {
  name?: string
  url?: string
}

export interface CatalogEntry {
  key: string
  collection: PromptCollection
  id: number
  title: string
  model: string
  promptTexts: string[]
  /** 数据集里的原始图片路径：相对路径（如 images/1145.jpeg）或绝对 URL。 */
  images: string[]
  source?: PromptSource
  /** 仅 GPT-Image-2 案例：来自 description 的「分类: xxx」。 */
  category?: string
}

/** 带入图像工作台的提示词预设。 */
export interface PromptPreset {
  title: string
  text: string
}

export interface DatasetManifest {
  generatedAt: string
  source: { kind: 'local' | 'online'; path?: string; url?: string }
  prompts: { file: string; count: number }
  gptImage2: { file: string; count: number }
}

export interface CatalogFilter {
  query: string
  collection: 'all' | PromptCollection
  /** GPT-Image-2 分类名；空串表示不筛选分类。 */
  category: string
}

export const GPT_CATEGORY_PATTERN = /^分类:\s*(.+)$/m

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

export function extractGptCategory(description: string | undefined): string | undefined {
  if (!description) return undefined
  const match = GPT_CATEGORY_PATTERN.exec(description)
  return match?.[1]?.trim() || undefined
}

function normalizeRecord(raw: RawPromptRecord, collection: PromptCollection): CatalogEntry | null {
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  const promptTexts = raw.prompts.filter((item) => typeof item === 'string' && item.trim().length > 0)
  if (!title || promptTexts.length === 0) return null
  const id = typeof raw.id === 'number' ? raw.id : Number(raw.id)
  const rawSource = raw.source
  const source = typeof rawSource === 'object' && rawSource !== null
    ? {
        name: typeof (rawSource as Record<string, unknown>).name === 'string' ? ((rawSource as Record<string, unknown>).name as string) : undefined,
        url: typeof (rawSource as Record<string, unknown>).url === 'string' ? ((rawSource as Record<string, unknown>).url as string) : undefined,
      }
    : undefined
  return {
    key: `${collection}:${id}`,
    collection,
    id,
    title,
    model: typeof raw.model === 'string' ? raw.model : '',
    promptTexts,
    images: asStringArray(raw.images),
    source: source?.name || source?.url ? source : undefined,
    category: collection === 'gpt-image-2' ? extractGptCategory(typeof raw.description === 'string' ? raw.description : undefined) : undefined,
  }
}

/** 把两份原始数据集归一化为统一目录；不合法记录跳过。 */
export function buildCatalog(promptsRaw: RawPromptDataset | undefined, gptImage2Raw: RawPromptDataset | undefined): CatalogEntry[] {
  const entries: CatalogEntry[] = []
  for (const [dataset, collection] of [
    [promptsRaw, 'prompts'],
    [gptImage2Raw, 'gpt-image-2'],
  ] as const) {
    for (const item of dataset?.items ?? []) {
      const entry = normalizeRecord(item, collection)
      if (entry) entries.push(entry)
    }
  }
  return entries
}

/** GPT-Image-2 分类及其条数（按条数降序）。 */
export function gptCategories(entries: CatalogEntry[]): { label: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const entry of entries) {
    if (entry.collection !== 'gpt-image-2' || !entry.category) continue
    counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
}

function searchBlob(entry: CatalogEntry): string {
  return [entry.title, entry.model, entry.category ?? '', ...entry.promptTexts].join(' ').toLowerCase()
}

/**
 * 按关键词（空格分词，全部命中）、数据集与分类筛选。
 * query 为空时表示不按关键词过滤。
 */
export function filterCatalog(entries: CatalogEntry[], filter: CatalogFilter): CatalogEntry[] {
  const tokens = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return entries.filter((entry) => {
    if (filter.collection !== 'all' && entry.collection !== filter.collection) return false
    if (filter.collection === 'gpt-image-2' && filter.category && entry.category !== filter.category) return false
    if (tokens.length === 0) return true
    const blob = searchBlob(entry)
    return tokens.every((token) => blob.includes(token))
  })
}

/**
 * 把数据集里的图片路径解析为远程候选 URL 列表（按优先级排列）。
 * - 绝对 http(s)/data URL 原样返回；
 * - 相对路径（如 images/1145.jpeg）先尝试站点缩略图（images-thumbs-{stem}-400.webp），
 *   再回退原图路径；加载失败交由 UI 逐级降级。
 */
export function imageCandidates(images: string[], base: string): string[] {
  const candidates: string[] = []
  for (const image of images) {
    if (/^(https?:|data:)/i.test(image)) {
      candidates.push(image)
      continue
    }
    const stem = image.replace(/^.*[/\\]/, '').replace(/\.[^.]+$/, '')
    if (stem) candidates.push(`${base}/images/thumbs/images-${stem}-400.webp`)
    candidates.push(`${base}/${image.replace(/^[/\\]+/, '')}`)
  }
  return candidates
}

/** 取条目第一段提示词作为带入图像工作台的预设文本。 */
export function promptPresetOf(entry: CatalogEntry): PromptPreset {
  return { title: entry.title, text: entry.promptTexts.join('\n\n') }
}

/** 复制文本到剪贴板（优先现代 API，失败回退 execCommand）。 */
export async function copyPromptText(text: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return
    }
  } catch {
    // 继续走回退路径
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  try {
    if (!document.execCommand('copy')) throw new Error('execCommand copy 失败')
  } finally {
    document.body.removeChild(textarea)
  }
}