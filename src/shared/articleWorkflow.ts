/** Independent Web article workflow, not an implementation of the Khazix engine. */
import { getArticleParagraphReviews, normalizeArticleSources, type ArticleParagraphReview, type ArticleSource } from './articleEvidence'

export const ARTICLE_WORKFLOW_STAGES = [
  '选题定位', '读者洞察', '核心观点', '文章大纲', '标题方案', '开篇引入', '正文初稿', '语言润色', '事实与发布检查',
] as const
export const ARTICLE_DRAFT_LIMIT = 30_000
export const ARTICLE_WORKFLOW_JSON_LIMIT = 2_000_000
export const ARTICLE_VERSION_LIMIT = 12
export const ARTICLE_VERSION_NAME_LIMIT = 80
export const ARTICLE_STYLE_PRESET_LIMIT = 20
export const ARTICLE_STYLE_PRESET_NAME_LIMIT = 80
export const ARTICLE_STYLES = {
  clear: { label: '清晰专业', instruction: '表达清晰克制，逻辑严谨，用具体内容替代抽象套话。' },
  warm: { label: '温暖叙事', instruction: '语言温暖自然，注重场景和共情，不编造经历与人物对白。' },
  lively: { label: '轻松口语', instruction: '语言简洁、口语化，有节奏感；不过度使用网络热词和感叹号。' },
} as const
export type ArticleStyle = keyof typeof ARTICLE_STYLES
export interface ArticleStylePreset {
  id: string
  name: string
  style: ArticleStyle
  styleInstruction: string
  createdAt: string
  updatedAt: string
}
export interface ArticleDraftVersion {
  id: string
  name: string
  content: string
  createdAt: string
  style: ArticleStyle
  styleInstruction: string
  sources: ArticleSource[]
}
export interface ArticleWorkflowState {
  stage: number
  drafts: string[]
  approved: boolean[]
  stale: boolean[]
  style: ArticleStyle
  styleInstruction: string
  versions: ArticleDraftVersion[]
  sources: ArticleSource[]
  paragraphReviews: ArticleParagraphReview[]
}

export function emptyArticleWorkflow(): ArticleWorkflowState {
  return { stage: 0, drafts: Array(9).fill(''), approved: Array(9).fill(false), stale: Array(9).fill(false), style: 'clear', styleInstruction: '', versions: [], sources: [], paragraphReviews: [] }
}

/** Restore old sessions conservatively: an empty/stale predecessor blocks later approvals. */
export function normalizeArticleWorkflow(value: unknown): ArticleWorkflowState {
  const empty = emptyArticleWorkflow()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return empty
  const input = value as Partial<ArticleWorkflowState>
  const drafts = Array.from({ length: 9 }, (_, i) => Array.isArray(input.drafts) && typeof input.drafts[i] === 'string' ? input.drafts[i].slice(0, ARTICLE_DRAFT_LIMIT) : '')
  const stale = Array.from({ length: 9 }, (_, i) => Array.isArray(input.stale) && input.stale[i] === true && Boolean(drafts[i]))
  let blocked = false
  const approved = drafts.map((draft, i) => {
    const confirmed = !blocked && Boolean(draft.trim()) && !stale[i] && Array.isArray(input.approved) && input.approved[i] === true
    if (!confirmed) blocked = true
    return confirmed
  })
  const seenVersionIds = new Set<string>()
  const versions: ArticleDraftVersion[] = []
  if (Array.isArray(input.versions)) {
    for (const rawVersion of input.versions.slice(-ARTICLE_VERSION_LIMIT)) {
      if (!rawVersion || typeof rawVersion !== 'object' || Array.isArray(rawVersion)) continue
      const version = rawVersion as Partial<ArticleDraftVersion>
      if (typeof version.id !== 'string' || !version.id.trim() || version.id.length > 120 || seenVersionIds.has(version.id)) continue
      if (typeof version.content !== 'string' || !version.content.trim()) continue
      const createdAt = typeof version.createdAt === 'string' && Number.isFinite(Date.parse(version.createdAt))
        ? new Date(version.createdAt).toISOString()
        : ''
      seenVersionIds.add(version.id)
      versions.push({
        id: version.id,
        name: typeof version.name === 'string' && version.name.trim()
          ? version.name.trim().slice(0, ARTICLE_VERSION_NAME_LIMIT)
          : `版本 ${versions.length + 1}`,
        content: version.content.slice(0, ARTICLE_DRAFT_LIMIT),
        createdAt,
        style: version.style && Object.hasOwn(ARTICLE_STYLES, version.style) ? version.style : empty.style,
        styleInstruction: typeof version.styleInstruction === 'string' ? version.styleInstruction.slice(0, 4000) : '',
        sources: normalizeArticleSources(version.sources),
      })
    }
  }
  const firstUnapproved = approved.findIndex((confirmed) => !confirmed)
  const maximumStage = firstUnapproved < 0 ? 8 : firstUnapproved
  const sources = normalizeArticleSources(input.sources)
  return {
    stage: Number.isInteger(input.stage) ? Math.min(maximumStage, Math.max(0, input.stage as number)) : 0,
    drafts, approved, stale,
    style: input.style && Object.hasOwn(ARTICLE_STYLES, input.style) ? input.style : empty.style,
    styleInstruction: typeof input.styleInstruction === 'string' ? input.styleInstruction.slice(0, 4000) : '',
    versions,
    sources,
    paragraphReviews: getArticleParagraphReviews(drafts[7], input.paragraphReviews, sources),
  }
}

export function parseArticleWorkflow(raw?: string): ArticleWorkflowState {
  try { return normalizeArticleWorkflow(JSON.parse(raw || '{}')) } catch { return emptyArticleWorkflow() }
}

/** Retain downstream text for reference but require revision and approval again. */
export function editArticleStage(state: ArticleWorkflowState, stage: number, text: string): ArticleWorkflowState {
  return {
    ...state,
    drafts: state.drafts.map((draft, i) => i === stage ? text.slice(0, ARTICLE_DRAFT_LIMIT) : draft),
    approved: state.approved.map((approved, i) => i >= stage ? false : approved),
    stale: state.stale.map((stale, i) => i === stage ? false : i > stage && Boolean(state.drafts[i]) ? true : stale),
    paragraphReviews: stage <= 7 ? [] : state.paragraphReviews,
  }
}

export function invalidateArticleWorkflow(state: ArticleWorkflowState): ArticleWorkflowState {
  return { ...state, stage: 0, approved: Array(9).fill(false), stale: state.drafts.map(Boolean), paragraphReviews: [] }
}

export function confirmArticleStage(state: ArticleWorkflowState): ArticleWorkflowState {
  const index = state.stage
  if (!state.drafts[index]?.trim() || state.stale[index] || state.approved.slice(0, index).some((approved) => !approved)) return state
  return { ...state, approved: state.approved.map((approved, i) => i === index ? true : approved), stage: Math.min(8, index + 1) }
}

/** Save only a human-approved, current full-article draft (stage 8 is the review step). */
export function saveArticleVersion(
  state: ArticleWorkflowState,
  version: { id: string; name: string; createdAt: string },
): ArticleWorkflowState {
  const content = state.drafts[7]?.trim()
  const id = version.id.trim()
  const name = version.name.trim().slice(0, ARTICLE_VERSION_NAME_LIMIT)
  if (!content || !state.approved[7] || state.stale[7] || !id || !name) return state
  const saved: ArticleDraftVersion = {
    id,
    name,
    content: content.slice(0, ARTICLE_DRAFT_LIMIT),
    createdAt: Number.isFinite(Date.parse(version.createdAt)) ? new Date(version.createdAt).toISOString() : '',
    style: state.style,
    styleInstruction: state.styleInstruction,
    sources: state.sources.map((source) => ({ ...source })),
  }
  return {
    ...state,
    versions: [...state.versions.filter((item) => item.id !== id), saved].slice(-ARTICLE_VERSION_LIMIT),
  }
}

/** Restore a saved version for review; it must be reconfirmed before export or publication. */
export function restoreArticleVersion(state: ArticleWorkflowState, versionId: string): ArticleWorkflowState {
  const version = state.versions.find((item) => item.id === versionId)
  if (!version) return state
  const drafts = state.drafts.map((draft, index) => index === 7 ? version.content : draft)
  const approved = state.approved.map((value, index) => index < 7 ? value : false)
  const stale = state.stale.map((value, index) => index < 7 ? value : index === 8 && Boolean(state.drafts[8]))
  stale[7] = false
  return {
    ...state,
    stage: 7,
    drafts,
    approved,
    stale,
    style: version.style,
    styleInstruction: version.styleInstruction,
    sources: version.sources.map((source) => ({ ...source })),
    paragraphReviews: [],
  }
}

export function deleteArticleVersion(state: ArticleWorkflowState, versionId: string): ArticleWorkflowState {
  if (!state.versions.some((item) => item.id === versionId)) return state
  return { ...state, versions: state.versions.filter((item) => item.id !== versionId) }
}

export interface ArticleQualityCheck { id: string; label: string; status: 'pass' | 'review' | 'warning'; detail: string }

/** Deterministic local checks only; claims needing external sources always remain manual. */
export function inspectArticle(text: string): { characters: number; issues: string[]; checks: ArticleQualityCheck[] } {
  const issues: string[] = []
  const checks: ArticleQualityCheck[] = []
  const add = (id: string, label: string, detail: string, status: ArticleQualityCheck['status'] = 'review') => checks.push({ id, label, status, detail })
  const unresolved = text.includes('【待核实】')
  add('evidence', '事实依据', unresolved ? '仍有待核实标记，请补齐来源或删去相关内容。' : '仅检查待核实标记；数字、引语、事件经过仍需人工对照来源。', unresolved ? 'warning' : 'review')
  add('logic', '逻辑一致性', '需人工确认观点与论据一致、段落衔接完整。')
  const title = text.split(/\r?\n/).find((line) => /^#\s/.test(line))
  add('title', '标题与正文', title ? '检测到标题行；是否准确概括正文需人工确认。' : '未检测到 Markdown 一级标题，请检查标题与正文是否匹配。', title ? 'review' : 'warning')
  const paragraphs = text.split(/\n\s*\n/)
  const longParagraph = paragraphs.some((paragraph) => paragraph.length > 350)
  add('readability', '移动端可读性', longParagraph ? '发现超过 350 字的段落，建议拆分。' : '未发现超过 350 字的段落。', longParagraph ? 'warning' : 'pass')
  const cliches = ['在当今社会', '随着时代的发展', '综上所述', '总而言之', '众所周知'].filter((phrase) => text.includes(phrase))
  add('cliches', '套话检查', cliches.length ? `发现可酌情精简的套话：${cliches.join('、')}。` : '未发现内置套话词表中的常见词。', cliches.length ? 'warning' : 'pass')
  const absoluteClaims = /(百分之百|100%|绝对有效|保证收益|包治)/.test(text)
  add('claims', '绝对化承诺', absoluteClaims ? '存在绝对化或效果承诺用语，请人工核验并修改。' : '未发现内置词表中的绝对化承诺。', absoluteClaims ? 'warning' : 'pass')
  add('sensitive', '敏感领域', '请人工核验医疗、金融、法律等专业建议、资质与平台规范。')
  add('originality', '原创与引用', '请核实引用来源、授权、个人信息和原创性。')
  add('publish', '发布信息', '请人工检查作者、摘要、封面、图片权利及公众号后台预览。')
  for (const check of checks) if (check.status === 'warning') issues.push(check.detail)
  return { characters: text.replace(/\s/g, '').length, issues, checks }
}
