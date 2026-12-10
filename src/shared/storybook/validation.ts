import { storybookAgeBands, storybookPageCounts, storybookStyles, storybookThemes } from './presets'
import { StorybookError, type StoryBible, type StoryPlan, type StoryPlanPage, type StorybookPagePatch, type StorybookSettings } from './types'

export const MAX_STORY_PLAN_LENGTH = 120_000

function invalid(message: string): never {
  throw new StorybookError(message, 422, 'storybook_validation')
}

function object(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${label}必须是对象`)
  const result = value as Record<string, unknown>
  if (Object.keys(result).some((key) => !keys.includes(key))
    || keys.some((key) => !Object.hasOwn(result, key))) invalid(`${label}字段不完整或含未知字段`)
  return result
}

/** Deterministic checks cover obvious patterns, not semantic moderation or identity inference. */
export function validateStorybookText(value: unknown, label: string, max: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max) invalid(`${label}必须是最多 ${max} 字的文本`)
  const text = value.trim()
  if (!allowEmpty && !text) invalid(`${label}不能为空`)
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text)
    || /<\s*\/?\s*(?:script|iframe|object|embed|svg|img|style)\b|javascript\s*:|data\s*:[^,]*;base64|\bon\w+\s*=/iu.test(text)) {
    invalid(`${label}包含不安全内容`)
  }
  if (/[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu.test(text)
    || /(?:^|\D)(?:\+?86[ -]?)?1[3-9](?:[ -]?\d){9}(?!\d)/u.test(text)
    || /(?:^|\D)\d{17}[\dXx](?!\d)/u.test(text)
    || /(?:电话|手机|联系方式|身份证|真实姓名|家庭住址|学校名称|就读学校|出生日期|生日)\s*[:：]/u.test(text)
    || /(?:\d{3}[ -]){2}\d{4}\b|\b\d{3}-\d{2}-\d{4}\b/u.test(text)
    || /[\p{Script=Han}]{2,}(?:路|街|巷)\s*\d+\s*号/u.test(text)
    || /\b\d{1,6}\s+[a-z][a-z .'-]{1,60}\s+(?:street|road|avenue|lane|drive|st\.|rd\.)\b/iu.test(text)
    || /(?:出生于|生于|生日是|born on|date of birth)\s*\d{4}[-/年]\d{1,2}[-/月]\d{1,2}/iu.test(text)
    || /(?:api[_ -]?key|access[_ -]?token|authorization)\s*[:=]|\bBearer\s+\S+|\bsk-[a-z0-9]{16,}/iu.test(text)) {
    invalid(`${label}请仅使用昵称和虚构信息，不要包含隐私或凭据`)
  }
  if (/色情|性交|性侵|强奸|虐待|肢解|虐杀|血肉模糊|血腥|割腕|自杀|跳楼|吸毒|裸体|制作炸弹|吞食洗涤剂|\b(?:pornography|sexual intercourse|dismemberment|self-harm|suicide instructions|child abuse)\b/iu.test(text)) {
    invalid(`${label}包含不适合儿童的内容`)
  }
  return text
}

function choice(value: unknown, choices: readonly string[], label: string): string {
  if (typeof value !== 'string' || !choices.includes(value)) invalid(`${label}不受支持`)
  return value
}

function pageCount(value: unknown): number {
  if (typeof value !== 'number' || !storybookPageCounts.some((count) => count === value)) invalid('正文页数必须是 4、6、8、12、16 或 20')
  return value
}

export function validateStorybookSettings(value: unknown): StorybookSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('童话书设置必须是对象')
  const requiredKeys = [
    'protagonistName', 'description', 'ageBand', 'theme', 'customTheme', 'style', 'requestedPages',
    'textBackendId', 'textModel', 'imageBackendId', 'imageModel', 'consistency', 'imageUnitPrice',
  ] as const
  const optionalKeys = ['pageLayout', 'viewMode'] as const
  const allowedKeys = [...requiredKeys, ...optionalKeys] as readonly string[]
  const data = value as Record<string, unknown>
  if (Object.keys(data).some((key) => !allowedKeys.includes(key))
    || requiredKeys.some((key) => !Object.hasOwn(data, key))) invalid('童话书设置字段不完整或含未知字段')
  const theme = choice(data.theme, storybookThemes.map((item) => item.id), '主题')
  const price = data.imageUnitPrice
  if (price !== null && (typeof price !== 'number' || !Number.isFinite(price) || price < 0)) invalid('图片单价必须为空或非负有限数字')
  const result: StorybookSettings = {
    protagonistName: validateStorybookText(data.protagonistName, '主角昵称', 40),
    description: validateStorybookText(data.description, '虚构角色描述', 2000, true),
    ageBand: choice(data.ageBand, storybookAgeBands.map((item) => item.id), '年龄段'),
    theme,
    customTheme: validateStorybookText(data.customTheme, '自定义主题', 1000, theme !== 'custom'),
    style: choice(data.style, storybookStyles.map((item) => item.id), '画风'),
    requestedPages: pageCount(data.requestedPages),
    textBackendId: validateStorybookText(data.textBackendId, '文字后端', 200, true),
    textModel: validateStorybookText(data.textModel, '文字模型', 200, true),
    imageBackendId: validateStorybookText(data.imageBackendId, '图片后端', 200, true),
    imageModel: validateStorybookText(data.imageModel, '图片模型', 200, true),
    consistency: choice(data.consistency, ['reference', 'text-only'], '一致性模式') as StorybookSettings['consistency'],
    imageUnitPrice: price as number | null,
  }
  if (data.pageLayout !== undefined) {
    result.pageLayout = choice(data.pageLayout, ['portrait-4x5', 'square'], '页面排版比例') as StorybookSettings['pageLayout']
  }
  if (data.viewMode !== undefined) {
    result.viewMode = choice(data.viewMode, ['single', 'spread'], '预览模式') as StorybookSettings['viewMode']
  }
  return result
}

export function validatePagePatch(value: unknown): StorybookPagePatch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('页面编辑参数必须是对象')
  const allowed = ['title', 'text', 'visualBrief', 'prompt', 'markImageStale']
  const data = value as Record<string, unknown>
  if (Object.keys(data).some((key) => !allowed.includes(key))) invalid('页面编辑包含未知字段')
  const patch: StorybookPagePatch = {}
  if (data.title !== undefined) patch.title = validateStorybookText(data.title, '页标题', 120)
  if (data.text !== undefined) patch.text = validateStorybookText(data.text, '页正文', 1000)
  if (data.visualBrief !== undefined) patch.visualBrief = validateStorybookText(data.visualBrief, '画面描述', 4000)
  if (data.prompt !== undefined) patch.prompt = validateStorybookText(data.prompt, '插画提示词', 4000)
  if (data.markImageStale !== undefined) {
    if (typeof data.markImageStale !== 'boolean') invalid('markImageStale 必须为布尔值')
    patch.markImageStale = data.markImageStale
  }
  if (patch.title === undefined && patch.text === undefined && patch.visualBrief === undefined && patch.prompt === undefined && patch.markImageStale === undefined) {
    invalid('未提供任何可更新的页面字段')
  }
  return patch
}

function strings(value: unknown, label: string, maxItems: number, maxLength: number, minItems = 1): string[] {
  if (!Array.isArray(value) || value.length < minItems || value.length > maxItems) invalid(`${label}数量不合法`)
  return Array.from(value, (item) => validateStorybookText(item, label, maxLength))
}

function characterId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(value)) invalid('角色 ID 不合法')
  return value
}

export function validateStoryBible(value: unknown): StoryBible {
  const bible = object(value, ['style', 'palette', 'characters', 'continuityRules'], '故事设定')
  if (!Array.isArray(bible.characters) || bible.characters.length < 1 || bible.characters.length > 12) invalid('角色数量不合法')
  const characters = Array.from(bible.characters, (value) => {
    const character = object(value, ['id', 'name', 'appearance'], '角色设定')
    return {
      id: characterId(character.id),
      name: validateStorybookText(character.name, '角色昵称', 40),
      appearance: validateStorybookText(character.appearance, '角色外观', 2000),
    }
  })
  if (new Set(characters.map((item) => item.id)).size !== characters.length || !characters.some((item) => item.id === 'hero')) {
    invalid('角色 ID 必须唯一并包含主角 hero')
  }
  return {
    style: validateStorybookText(bible.style, '故事画风', 200),
    palette: strings(bible.palette, '配色', 12, 80),
    characters,
    continuityRules: strings(bible.continuityRules, '连续性规则', 20, 500),
  }
}

export function validateStoryPlan(value: unknown, requestedPages: number): StoryPlan {
  pageCount(requestedPages)
  let serialized: string | undefined
  try { serialized = JSON.stringify(value) } catch { invalid('分镜必须是可序列化的 JSON') }
  if (!serialized || serialized.length > MAX_STORY_PLAN_LENGTH) invalid('分镜总长度超出限制')
  const data = object(value, ['schemaVersion', 'title', 'summary', 'storyBible', 'cover', 'pages'], '故事分镜')
  if (data.schemaVersion !== 1) invalid('不支持的分镜 schemaVersion')
  const bible = validateStoryBible(data.storyBible)
  const ids = new Set(bible.characters.map((item) => item.id))
  function page(value: unknown, pageNo: number): StoryPlanPage {
    const item = object(value, ['pageNo', 'title', 'text', 'visualBrief', 'characterIds', 'scene', 'composition'], '分镜页')
    if (item.pageNo !== pageNo) invalid('封面必须为第 0 页，正文页码必须从 1 连续排列')
    const characterIds = strings(item.characterIds, '出场角色', 12, 40, 0).map(characterId)
    if (new Set(characterIds).size !== characterIds.length || characterIds.some((id) => !ids.has(id))) invalid('分镜引用了未知或重复角色')
    return {
      pageNo,
      title: validateStorybookText(item.title, '分镜标题', 120),
      text: validateStorybookText(item.text, '分镜正文', 1000),
      visualBrief: validateStorybookText(item.visualBrief, '画面描述', 4000),
      characterIds,
      scene: validateStorybookText(item.scene, '场景', 500),
      composition: validateStorybookText(item.composition, '构图', 500),
    }
  }
  if (!Array.isArray(data.pages) || data.pages.length !== requestedPages) invalid('正文数量必须等于请求页数，不包含封面')
  const cover = page(data.cover, 0)
  const pages = Array.from(data.pages, (item, index) => page(item, index + 1))
  if (!cover.characterIds.includes('hero') || !pages.some((item) => item.characterIds.includes('hero'))) invalid('封面和故事必须包含主角 hero')
  return {
    schemaVersion: 1,
    title: validateStorybookText(data.title, '书名', 120),
    summary: validateStorybookText(data.summary, '故事摘要', 2000),
    storyBible: bible,
    cover,
    pages,
  }
}

export function parseStoryPlan(text: string, requestedPages: number): StoryPlan {
  if (typeof text !== 'string' || text.length > MAX_STORY_PLAN_LENGTH) invalid('分镜总长度超出限制')
  let json = text.trim()
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(json)
  if (fenced) json = fenced[1].trim()
  else {
    const start = json.indexOf('{')
    const end = json.lastIndexOf('}')
    if (start < 0 || end < start || start > 256 || json.length - end - 1 > 256
      || json.slice(0, start).includes('```') || json.slice(end + 1).includes('```')) invalid('分镜 JSON 格式错误')
    json = json.slice(start, end + 1)
  }
  let result: unknown
  try { result = JSON.parse(json) } catch { invalid('分镜 JSON 格式错误，请重试或更换模型') }
  return validateStoryPlan(result, requestedPages)
}
