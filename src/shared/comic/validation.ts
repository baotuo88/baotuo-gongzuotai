import type {
  BackendCapabilities,
  ComicAspectRatio,
  ComicCharacter,
  ComicEngineKind,
  ComicEnqueueRequest,
  ComicErrorCode,
  ComicStoryboard,
  ComicStoryboardPage,
  ComicWorkflowRecord,
  SourceBlock,
  StoryDiffusionAnchorPlan,
} from './types'

export const VALID_ASPECT_RATIOS: readonly ComicAspectRatio[] = ['1:1', '3:4', '9:16', '16:9']
export const MIN_PAGE_COUNT = 1
export const MAX_PAGE_COUNT = 20
export const MAX_SOURCE_IMAGES = 20
export const MAX_SINGLE_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_TOTAL_IMAGE_BYTES = 100 * 1024 * 1024

export interface ValidationIssue {
  code: ComicErrorCode
  message: string
}

/** 根据比例返回标准生图分辨率（保持构图，不拉伸）。 */
export function resolveAspectDimensions(
  ratio: ComicAspectRatio,
  engine: ComicEngineKind = 'online',
): { width: number; height: number } {
  // StoryDiffusion (SDXL) 偏向 1024 级且为 64 倍数，低显存实验可由 worker 再缩放。
  if (engine === 'storydiffusion') {
    switch (ratio) {
      case '1:1': return { width: 1024, height: 1024 }
      case '3:4': return { width: 896, height: 1152 }
      case '9:16': return { width: 768, height: 1344 }
      case '16:9': return { width: 1344, height: 768 }
    }
  }
  switch (ratio) {
    case '1:1': return { width: 1024, height: 1024 }
    case '3:4': return { width: 896, height: 1152 }
    case '9:16': return { width: 768, height: 1344 }
    case '16:9': return { width: 1344, height: 768 }
  }
}

/** 自动张数决策：根据素材文字长度与内容图片数量选出 4~8 张。 */
export function resolveAutoPageCount(sourceBlocks: SourceBlock[]): number {
  const totalTextLen = sourceBlocks
    .filter((b) => b.type === 'text' && b.text?.trim())
    .reduce((sum, b) => sum + b.text!.trim().length, 0)
  const contentImageCount = sourceBlocks.filter(
    (b) => b.type === 'image' && (b.purpose ?? 'content') === 'content' && b.assetId,
  ).length

  if (totalTextLen === 0 && contentImageCount > 0) {
    return Math.min(8, Math.max(4, contentImageCount >= 6 ? 6 : Math.max(4, contentImageCount)))
  }
  if (totalTextLen < 120) return 4
  if (totalTextLen < 420) return 6
  return 8
}

/** 规范化并校验素材块（要求至少存在 1 条有效文字或 1 张有效图片）。 */
export function normalizeSourceBlocks(raw: unknown): SourceBlock[] {
  if (!Array.isArray(raw)) return []
  const normalized: SourceBlock[] = []
  let order = 0
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const block = item as Record<string, unknown>
    const id = typeof block.id === 'string' && block.id.trim() ? block.id.trim().slice(0, 80) : `blk-${order + 1}`
    if (block.type === 'text') {
      const text = typeof block.text === 'string' ? block.text.replace(/\r\n/g, '\n') : ''
      if (!text.trim()) continue
      normalized.push({
        id,
        type: 'text',
        order: order++,
        text: text.slice(0, 30_000),
      })
    } else if (block.type === 'image') {
      const assetId = typeof block.assetId === 'string' ? block.assetId.trim() : ''
      if (!assetId) continue
      const purpose = block.purpose === 'style' || block.purpose === 'character' ? block.purpose : 'content'
      normalized.push({
        id,
        type: 'image',
        order: order++,
        assetId,
        purpose,
        ...(typeof block.alt === 'string' && block.alt.trim() ? { alt: block.alt.trim().slice(0, 300) } : {}),
        ...(typeof block.name === 'string' && block.name.trim() ? { name: block.name.trim().slice(0, 200) } : {}),
        ...(typeof block.mimeType === 'string' && block.mimeType.trim() ? { mimeType: block.mimeType.trim().slice(0, 80) } : {}),
      })
    }
  }
  return normalized
}

export function hasEffectiveComicInput(blocks: SourceBlock[]): boolean {
  return blocks.some(
    (b) => (b.type === 'text' && Boolean(b.text?.trim())) || (b.type === 'image' && Boolean(b.assetId)),
  )
}

/** 评估后端能力矩阵（不假设所有 OpenAI 兼容 API 都支持视觉或参考图）。 */
export function evaluateBackendCapabilities(input: {
  engine: ComicEngineKind
  hasTextBackend: boolean
  hasVisionBackend: boolean
  imageBackend?: {
    kind: string
    llm?: { baseUrl?: string; model?: string }
    comfyui?: { server?: string; checkpoint?: string; unet?: string; clip?: string; vae?: string }
  } | null
  workflow?: ComicWorkflowRecord | null
  storyDiffusionReady?: boolean
  storyDiffusionMode?: 'text-only' | 'photomaker'
}): BackendCapabilities {
  const base: BackendCapabilities = {
    text: input.hasTextBackend,
    vision: input.hasVisionBackend,
    textToImage: false,
    imageToImage: false,
    styleRef: false,
    characterRef: false,
    multiRef: false,
    sequenceConsistency: false,
    supportedRatios: ['1:1', '3:4', '9:16', '16:9'],
    minPages: 1,
    maxPages: 20,
  }

  if (input.engine === 'storydiffusion') {
    const isPhotoMaker = input.storyDiffusionMode === 'photomaker'
    return {
      ...base,
      textToImage: Boolean(input.storyDiffusionReady),
      imageToImage: isPhotoMaker && Boolean(input.storyDiffusionReady),
      styleRef: false,
      characterRef: isPhotoMaker && Boolean(input.storyDiffusionReady),
      multiRef: false,
      sequenceConsistency: Boolean(input.storyDiffusionReady),
      minPages: 3,
      maxPages: 12,
      note: isPhotoMaker
        ? 'StoryDiffusion PhotoMaker 模式：需至少 3 张分镜、最多 2 名角色且不支持双角色同框参考图'
        : 'StoryDiffusion 连续漫画引擎：需至少 3 张分镜、最多 2 名角色，建议 20GB+ 显存（16GB 为实验适配）',
    }
  }

  if (input.engine === 'comfyui') {
    const configured = Boolean(input.imageBackend?.kind === 'comfyui' && input.imageBackend.comfyui?.server)
    if (!configured) {
      return { ...base, note: '未配置 ComfyUI 后端' }
    }
    if (input.workflow) {
      const caps = new Set(input.workflow.capabilities)
      const verified = input.workflow.verified && input.workflow.enabled
      return {
        ...base,
        textToImage: caps.has('textToImage') || input.workflow.purpose === 'textToImage',
        imageToImage: verified && caps.has('imageToImage'),
        styleRef: verified && caps.has('styleRef'),
        characterRef: verified && caps.has('characterRef'),
        multiRef: verified && caps.has('multiRef'),
        sequenceConsistency: false,
        note: verified
          ? `已绑定 ComfyUI 工作流「${input.workflow.name}」`
          : `工作流「${input.workflow.name}」尚未经连接与节点核验，参考图/图生图能力已保守关闭`,
      }
    }
    const cfg = input.imageBackend?.comfyui
    const hasCheckpoint = Boolean(cfg?.checkpoint?.trim())
    const isQwenEdit = !hasCheckpoint && /qwen[_-]image[_-]edit/i.test(cfg?.unet?.trim() || 'qwen_image_edit')
    return {
      ...base,
      textToImage: true,
      imageToImage: hasCheckpoint || isQwenEdit,
      styleRef: hasCheckpoint || isQwenEdit,
      characterRef: hasCheckpoint || isQwenEdit,
      multiRef: isQwenEdit,
      sequenceConsistency: false,
      note: '使用内置 ComfyUI 预设工作流；自定义多参考图建议绑定已验证的工作流映射',
    }
  }

  // online (OpenAI-compatible image provider)
  const hasOnlineImage = Boolean(
    input.imageBackend?.kind === 'llm-image' && input.imageBackend.llm?.baseUrl && input.imageBackend.llm?.model,
  )
  return {
    ...base,
    textToImage: hasOnlineImage,
    imageToImage: hasOnlineImage,
    styleRef: hasOnlineImage,
    characterRef: hasOnlineImage,
    multiRef: hasOnlineImage,
    sequenceConsistency: false,
    note: hasOnlineImage
      ? '使用第三方图片 API（参考图与图生图能力依具体服务商与模型支持为准）'
      : '未配置第三方图片 API 后端',
  }
}

/** 校验生成请求（数量、比例、引擎限制、输入存在性等）。 */
export function validateComicEnqueueRequest(
  req: ComicEnqueueRequest,
  capabilities: BackendCapabilities,
): { ok: true; pageCount: number; aspectRatio: ComicAspectRatio; blocks: SourceBlock[] } | { ok: false; issue: ValidationIssue } {
  const blocks = normalizeSourceBlocks(req.sourceBlocks)
  if (!hasEffectiveComicInput(blocks)) {
    return { ok: false, issue: { code: 'PLAN_INVALID', message: '请先输入文字或粘贴/上传至少一张素材图片' } }
  }
  const imageBlocks = blocks.filter((b) => b.type === 'image')
  if (imageBlocks.length > MAX_SOURCE_IMAGES) {
    return { ok: false, issue: { code: 'PLAN_INVALID', message: `单次最多支持 ${MAX_SOURCE_IMAGES} 张素材图片` } }
  }

  const aspectRatio: ComicAspectRatio = req.aspectRatio && VALID_ASPECT_RATIOS.includes(req.aspectRatio)
    ? req.aspectRatio
    : '3:4'
  if (!capabilities.supportedRatios.includes(aspectRatio)) {
    return { ok: false, issue: { code: 'ENGINE_UNSUPPORTED', message: `当前引擎不支持 ${aspectRatio} 比例，请切换比例或更换生图引擎` } }
  }

  let resolvedCount: number
  if (req.pageCount === undefined || req.pageCount === 'auto') {
    resolvedCount = resolveAutoPageCount(blocks)
  } else {
    const n = Number(req.pageCount)
    if (!Number.isInteger(n) || n < MIN_PAGE_COUNT || n > MAX_PAGE_COUNT) {
      return { ok: false, issue: { code: 'PLAN_INVALID', message: `图片数量必须为 ${MIN_PAGE_COUNT}–${MAX_PAGE_COUNT} 之间的正整数` } }
    }
    resolvedCount = n
  }

  const engine = req.engine ?? 'online'
  if (engine === 'storydiffusion' && resolvedCount < 3) {
    return {
      ok: false,
      issue: {
        code: 'ENGINE_UNSUPPORTED',
        message: 'StoryDiffusion 至少需要 3 张连续分镜（单张或 2 张任务请手动切换为在线图片 API 或 ComfyUI，系统不会静默切换）',
      },
    }
  }
  if (resolvedCount < capabilities.minPages || resolvedCount > capabilities.maxPages) {
    return {
      ok: false,
      issue: {
        code: 'ENGINE_UNSUPPORTED',
        message: `当前引擎支持 ${capabilities.minPages}–${capabilities.maxPages} 张分镜，请调整张数或切换引擎`,
      },
    }
  }

  if (!capabilities.text) {
    return {
      ok: false,
      issue: { code: 'CONFIG_MISSING', message: '尚未配置可用的文字模型，请先在「设置中心」或右上角引擎设置中配置文字模型' },
    }
  }

  // 纯图片输入且无手动说明时，需要视觉模型能力（绝不假装已看懂图片）。
  const hasText = blocks.some((b) => b.type === 'text' && b.text?.trim())
  const hasContentImages = blocks.some((b) => b.type === 'image' && (b.purpose ?? 'content') === 'content')
  if (!hasText && hasContentImages && !capabilities.vision && !req.manualImageNotes?.trim()) {
    return {
      ok: false,
      issue: {
        code: 'VISION_UNSUPPORTED',
        message: '当前未配置支持视觉理解的模型，无法直接理解纯图片内容；请配置多模态视觉模型，或在输入框补充图片文字说明后再生成',
      },
    }
  }

  if (!req.previewStoryboardOnly && !capabilities.textToImage) {
    const hint = engine === 'storydiffusion'
      ? 'StoryDiffusion 推理服务未就绪或未连接，请先在引擎设置中启动并测试连接'
      : engine === 'comfyui'
        ? '尚未配置或启用可用的 ComfyUI 后端，请先在设置中心配置 ComfyUI'
        : '尚未配置可用的图片模型，请先到「设置中心」添加图片后端'
    return { ok: false, issue: { code: 'CONFIG_MISSING', message: hint } }
  }

  return { ok: true, pageCount: resolvedCount, aspectRatio, blocks }
}

/** 严格校验分镜 JSON：张数、序号唯一、角色引用存在、字符串长度及安全性。 */
export function validateStoryboard(
  raw: unknown,
  expectedPageCount: number,
): { ok: true; storyboard: ComicStoryboard } | { ok: false; errors: string[] } {
  const errors: string[] = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['分镜输出不是合法的 JSON 对象'] }
  }
  const obj = raw as Record<string, unknown>

  const title = typeof obj.title === 'string' ? obj.title.trim() : ''
  if (!title) errors.push('缺少标题 title')
  if (title.length > 120) errors.push('标题过长（超过 120 字）')

  const description = typeof obj.description === 'string' ? obj.description.trim() : ''
  if (description.length > 3000) errors.push('发布文案 description 过长（超过 3000 字）')

  const tags = Array.isArray(obj.tags)
    ? obj.tags
      .filter((t): t is string => typeof t === 'string')
      .map((t) => t.trim().replace(/^#/, ''))
      .filter(Boolean)
      .slice(0, 12)
    : []

  const characters: ComicCharacter[] = []
  const characterIds = new Set<string>()
  if (Array.isArray(obj.characters)) {
    for (let i = 0; i < obj.characters.length; i++) {
      const c = obj.characters[i]
      if (!c || typeof c !== 'object') {
        errors.push(`characters[${i}] 格式无效`)
        continue
      }
      const rec = c as Record<string, unknown>
      const id = typeof rec.id === 'string' ? rec.id.trim() : ''
      const name = typeof rec.name === 'string' ? rec.name.trim() : ''
      const desc = typeof rec.description === 'string' ? rec.description.trim() : ''
      if (!id) { errors.push(`characters[${i}] 缺少 id`); continue }
      if (characterIds.has(id)) { errors.push(`角色 id 重复: ${id}`); continue }
      if (!name) { errors.push(`角色 ${id} 缺少名称 name`); continue }
      characterIds.add(id)
      const refIds = Array.isArray(rec.referenceAssetIds)
        ? rec.referenceAssetIds.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        : []
      characters.push({
        id: id.slice(0, 64),
        name: name.slice(0, 64),
        description: desc.slice(0, 400),
        referenceAssetIds: refIds,
      })
    }
  }

  if (!Array.isArray(obj.pages)) {
    return { ok: false, errors: [...errors, '缺少分镜数组 pages'] }
  }
  if (obj.pages.length !== expectedPageCount) {
    errors.push(`分镜张数不符：期望 ${expectedPageCount} 张，实际返回 ${obj.pages.length} 张`)
  }

  const seenIndices = new Set<number>()
  const pages: ComicStoryboardPage[] = []
  for (let i = 0; i < obj.pages.length; i++) {
    const p = obj.pages[i]
    if (!p || typeof p !== 'object') {
      errors.push(`pages[${i}] 格式无效`)
      continue
    }
    const rec = p as Record<string, unknown>
    const index = Number(rec.index)
    if (!Number.isInteger(index) || index < 1 || index > expectedPageCount) {
      errors.push(`pages[${i}].index 无效：${String(rec.index)}`)
    } else if (seenIndices.has(index)) {
      errors.push(`分镜序号重复：${index}`)
    } else {
      seenIndices.add(index)
    }

    const scene = typeof rec.scene === 'string' ? rec.scene.trim() : ''
    const caption = typeof rec.caption === 'string' ? rec.caption.trim() : ''
    const imagePrompt = typeof rec.imagePrompt === 'string' ? rec.imagePrompt.trim() : ''
    const negativePrompt = typeof rec.negativePrompt === 'string' ? rec.negativePrompt.trim() : ''

    if (!imagePrompt) errors.push(`第 ${i + 1} 张分镜缺少英文绘画提示词 imagePrompt`)
    if (imagePrompt.length > 2000) errors.push(`第 ${i + 1} 张分镜 imagePrompt 过长`)
    if (caption.length > 300) errors.push(`第 ${i + 1} 张分镜旁白 caption 过长`)

    const pageCharIds = Array.isArray(rec.characterIds)
      ? rec.characterIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : []
    for (const cid of pageCharIds) {
      if (characterIds.size > 0 && !characterIds.has(cid)) {
        errors.push(`第 ${i + 1} 张分镜引用了不存在的角色 id: ${cid}`)
      }
    }

    const dialogues: Array<{ speakerId: string; text: string }> = []
    if (Array.isArray(rec.dialogues)) {
      for (const d of rec.dialogues) {
        if (!d || typeof d !== 'object') continue
        const dRec = d as Record<string, unknown>
        const speakerId = typeof dRec.speakerId === 'string' ? dRec.speakerId.trim() : ''
        const text = typeof dRec.text === 'string' ? dRec.text.trim() : ''
        if (!text) continue
        if (speakerId && characterIds.size > 0 && !characterIds.has(speakerId)) {
          errors.push(`第 ${i + 1} 张分镜对白引用了不存在的说话人 id: ${speakerId}`)
        }
        dialogues.push({ speakerId, text: text.slice(0, 120) })
      }
    }

    pages.push({
      index: Number.isInteger(index) ? index : i + 1,
      scene: scene.slice(0, 200),
      caption: caption.slice(0, 300),
      dialogues,
      imagePrompt: imagePrompt.slice(0, 2000),
      negativePrompt: negativePrompt.slice(0, 800),
      characterIds: pageCharIds,
    })
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  pages.sort((a, b) => a.index - b.index)
  return {
    ok: true,
    storyboard: {
      title,
      description,
      tags,
      characters,
      pages,
    },
  }
}

/**
 * 构建 StoryDiffusion 隐藏角色锚点与输出分镜映射计划（遵循 TECH_SPEC 8.1）。
 * - 至少 3 条用户分镜提示词
 * - 低显存版最多 2 名角色
 * - PhotoMaker 模式禁止双角色同框
 * - 隐藏锚点不计入用户所选张数，输出严格按 outputPanelIndices 映射回用户分镜顺序
 */
export function buildStoryDiffusionAnchorPlan(
  characters: ComicCharacter[],
  pages: ComicStoryboardPage[],
  mode: 'text-only' | 'photomaker' = 'text-only',
): { ok: true; plan: StoryDiffusionAnchorPlan } | { ok: false; issue: ValidationIssue } {
  if (pages.length < 3) {
    return {
      ok: false,
      issue: {
        code: 'ENGINE_UNSUPPORTED',
        message: 'StoryDiffusion 至少需要 3 张分镜；1–2 张任务请改用在线图片 API 或 ComfyUI',
      },
    }
  }
  if (characters.length > 2) {
    return {
      ok: false,
      issue: {
        code: 'ENGINE_UNSUPPORTED',
        message: `StoryDiffusion 低显存引擎当前最多支持 2 名固定角色（当前共 ${characters.length} 名），请精简角色或切换为在线 API / ComfyUI 多参考工作流`,
      },
    }
  }
  if (mode === 'photomaker') {
    const dualPage = pages.find((p) => p.characterIds.length >= 2)
    if (dualPage) {
      return {
        ok: false,
        issue: {
          code: 'ENGINE_UNSUPPORTED',
          message: `StoryDiffusion PhotoMaker 模式不支持双角色同框（第 ${dualPage.index} 张同时出现多名角色）；请切回纯文本一致性模式或使用 ComfyUI / 在线生图引擎`,
        },
      }
    }
  }

  const characterTags: Record<string, string> = {}
  const anchorPrompts: string[] = []
  for (const c of characters) {
    const cleanTag = `(${c.id.replace(/[^a-zA-Z0-9_-]/g, '') || 'char'})`
    characterTags[c.id] = cleanTag
    // 隐藏锚点用于稳定 StoryDiffusion id_bank 特征，不计入最终交付张数。
    anchorPrompts.push(`${cleanTag} ${c.description || c.name}, front-facing character reference portrait, neutral studio background`)
  }

  const panelPrompts = pages.map((page) => {
    const tags = page.characterIds
      .map((id) => characterTags[id])
      .filter(Boolean)
    const prefix = tags.length > 0 ? `${tags.join(' and ')} ` : ''
    return `${prefix}${page.imagePrompt}`.trim()
  })

  const anchorCount = anchorPrompts.length
  const allPrompts = [...anchorPrompts, ...panelPrompts]
  const outputPanelIndices = panelPrompts.map((_, idx) => anchorCount + idx)

  return {
    ok: true,
    plan: {
      idLength: Math.max(1, anchorCount),
      anchorPrompts,
      panelPrompts,
      allPrompts,
      anchorCount,
      outputPanelIndices,
      characterTags,
    },
  }
}

/**
 * 中文标点避头尾换行算法（纯函数，保证预览与服务端渲染一致）。
 * - 避头标点不得出现在行首：，。！？、；：》」』）】…—,.!?;:)
 * - 避尾标点不得孤立在行尾：《「『（【(
 */
const NO_LINE_START = /^[，。！？、；：》」』）】…—,.!?;:\])%]/
const NO_LINE_END = /[《「『（【([“‘]$/

export function wrapChineseText(text: string, maxUnitsPerLine: number, maxLines = 4): string[] {
  const cleaned = text.replace(/\r\n/g, '\n').trim()
  if (!cleaned) return []
  const limit = Math.max(4, maxUnitsPerLine)
  const paragraphs = cleaned.split('\n')
  const lines: string[] = []

  const charUnits = (ch: string): number => (/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 1 : 0.56)

  for (const para of paragraphs) {
    const trimmed = para.trim()
    if (!trimmed) continue
    const chars = Array.from(trimmed)
    let cur = ''
    let units = 0

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i]
      const u = charUnits(ch)
      if (cur && units + u > limit) {
        // 如果当前字符是避头标点，允许并入本行末尾避免出现在下行开头。
        if (NO_LINE_START.test(ch)) {
          cur += ch
          lines.push(cur)
          cur = ''
          units = 0
          continue
        }
        // 如果当前行尾是避尾标点，把它移到下一行开头。
        if (NO_LINE_END.test(cur) && cur.length > 1) {
          const last = cur.slice(-1)
          lines.push(cur.slice(0, -1))
          cur = last + ch
          units = charUnits(last) + u
          continue
        }
        lines.push(cur)
        cur = ch
        units = u
      } else {
        cur += ch
        units += u
      }
    }
    if (cur) lines.push(cur)
  }

  if (lines.length <= maxLines) return lines
  const sliced = lines.slice(0, maxLines)
  const last = sliced[maxLines - 1]
  sliced[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : `${last}…`
  return sliced
}

export interface ParsedClipboardFragment {
  type: 'text' | 'image-data' | 'remote-image-url'
  value: string
  alt?: string
}

/**
 * 安全解析剪贴板 HTML（纯函数，不执行任何脚本、不自动拉取远程 URL）：
 * - 剔除 script/style/iframe/object/embed/svg 标签及事件属性
 * - 过滤 javascript: / vbscript: / data:text/html 等危险协议
 * - 保留文字与图片的先后顺序、保留段落换行
 * - 远程图片 URL 仅记录为 remote-image-url 供界面提示，不自动抓取
 */
export function parseSafeClipboardHtml(html: string): ParsedClipboardFragment[] {
  if (!html || !html.trim()) return []

  // 移除危险容器块及其内容
  let safe = html
    .replace(/<(script|style|iframe|object|embed|noscript|template)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')

  // 用唯一占位标记保留 img 标签在文本流中的顺序
  const tokens: Array<{ index: number; raw: string; src: string; alt: string }> = []
  const placeholderPrefix = '\uE000IMG_'
  const placeholderSuffix = '\uE001'

  safe = safe.replace(/<img\b([^>]*)>/gi, (_full, attrs: string) => {
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
    const rawSrc = decodeHtmlEntities((srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? '').trim())
    const alt = decodeHtmlEntities((altMatch?.[1] ?? altMatch?.[2] ?? altMatch?.[3] ?? '').trim())
    if (!rawSrc) return ''
    const idx = tokens.length
    tokens.push({ index: idx, raw: rawSrc, src: rawSrc, alt })
    return `\n${placeholderPrefix}${idx}${placeholderSuffix}\n`
  })

  // 块级标签转为换行，保留段落结构
  safe = safe
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, '')

  const decoded = decodeHtmlEntities(safe)
  const fragments: ParsedClipboardFragment[] = []
  const splitRegex = /\uE000IMG_(\d+)\uE001/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  const pushText = (chunk: string) => {
    const text = chunk
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    if (text) fragments.push({ type: 'text', value: text })
  }

  while ((match = splitRegex.exec(decoded)) !== null) {
    pushText(decoded.slice(lastIndex, match.index))
    const token = tokens[Number(match[1])]
    if (token) {
      const src = token.src
      // 严禁危险协议（javascript: / vbscript: / data:text/html 等）
      if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(src)) {
        fragments.push({ type: 'image-data', value: src.replace(/\s+/g, ''), alt: token.alt || undefined })
      } else if (/^https?:\/\//i.test(src)) {
        fragments.push({ type: 'remote-image-url', value: src, alt: token.alt || undefined })
      }
    }
    lastIndex = match.index + match[0].length
  }
  pushText(decoded.slice(lastIndex))

  return fragments
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
}
