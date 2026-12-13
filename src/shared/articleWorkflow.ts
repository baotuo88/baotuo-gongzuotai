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
export const ARTICLE_LENGTHS = {
  concise: { label: '精简篇幅', target: '约 800–1,200 个汉字', min: 800, max: 1200, instruction: '控制正文精炼，优先保留一个核心观点和必要论据，不为凑长度重复表达。' },
  standard: { label: '标准篇幅', target: '约 1,500–2,500 个汉字', min: 1500, max: 2500, instruction: '按主题需要展开论证，保证信息完整、段落清楚；不要为了达到字数编造事实。' },
  inDepth: { label: '深度长文', target: '约 3,000–5,000 个汉字', min: 3000, max: 5000, instruction: '在素材充分的范围内深入展开背景、论据、限制和建议；素材不足时明确指出，不得重复灌水或虚构。' },
} as const
export type ArticleLength = keyof typeof ARTICLE_LENGTHS
export const ARTICLE_ARCHETYPES = {
  explainer: { label: '解释说明', instruction: '先给结论和读者收益，再解释概念、原因、影响与适用边界；结构清楚，避免把相关性写成因果。' },
  analysis: { label: '观点分析', instruction: '明确提出可讨论的核心判断，依次给出素材依据、推理过程、可能的反例或限制和审慎结论；区分事实与观点。' },
  practical: { label: '实用指南', instruction: '按读者可执行的步骤或检查清单组织内容，说明前置条件、常见错误和适用限制；不能臆造专业建议。' },
  narrative: { label: '真实叙事', instruction: '按素材中有据可查的时间和事件组织叙述，突出转折与反思；不虚构第一人称经历、人物对白或细节。' },
  report: { label: '事实报道', instruction: '先说明已知事实及来源，再补充背景、影响和仍未知的信息；清楚区分已核实事实、推断与待核实内容。' },
} as const
export type ArticleArchetype = keyof typeof ARTICLE_ARCHETYPES
export interface ArticleStylePreset {
  id: string
  name: string
  style: ArticleStyle
  styleInstruction: string
  length: ArticleLength
  archetype: ArticleArchetype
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
  length: ArticleLength
  archetype: ArticleArchetype
  sources: ArticleSource[]
}
export interface ArticleWorkflowState {
  stage: number
  drafts: string[]
  approved: boolean[]
  stale: boolean[]
  style: ArticleStyle
  styleInstruction: string
  length: ArticleLength
  archetype: ArticleArchetype
  versions: ArticleDraftVersion[]
  sources: ArticleSource[]
  paragraphReviews: ArticleParagraphReview[]
}

export function emptyArticleWorkflow(): ArticleWorkflowState {
  return { stage: 0, drafts: Array(9).fill(''), approved: Array(9).fill(false), stale: Array(9).fill(false), style: 'clear', styleInstruction: '', length: 'standard', archetype: 'explainer', versions: [], sources: [], paragraphReviews: [] }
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
        length: version.length && Object.hasOwn(ARTICLE_LENGTHS, version.length) ? version.length : empty.length,
        archetype: version.archetype && Object.hasOwn(ARTICLE_ARCHETYPES, version.archetype) ? version.archetype : empty.archetype,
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
    length: input.length && Object.hasOwn(ARTICLE_LENGTHS, input.length) ? input.length : empty.length,
    archetype: input.archetype && Object.hasOwn(ARTICLE_ARCHETYPES, input.archetype) ? input.archetype : empty.archetype,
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
    length: state.length,
    archetype: state.archetype,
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
    length: version.length,
    archetype: version.archetype,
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
export function inspectArticle(text: string, options?: {
  length?: ArticleLength
  archetype?: ArticleArchetype
  sources?: ArticleSource[]
  paragraphReviews?: ArticleParagraphReview[]
}): { characters: number; issues: string[]; checks: ArticleQualityCheck[] } {
  const characters = text.replace(/\s/g, '').length
  const issues: string[] = []
  const checks: ArticleQualityCheck[] = []
  const add = (id: string, label: string, detail: string, status: ArticleQualityCheck['status'] = 'review') => checks.push({ id, label, status, detail })
  const unresolved = text.includes('【待核实】')
  add('evidence', '事实依据', unresolved ? '仍有待核实标记，请补齐来源或删去相关内容。' : '仅检查待核实标记；数字、引语、事件经过仍需人工对照来源。', unresolved ? 'warning' : 'review')
  const sourceCount = options?.sources?.length ?? 0
  const citations = [...text.matchAll(/【来源\s*(\d+)】/g)].map((match) => Number(match[1]))
  const invalidCitations = citations.filter((number) => !Number.isInteger(number) || number < 1 || number > sourceCount)
  if (sourceCount === 0) {
    add('citations', '来源编号', '尚未登记结构化来源；请人工确认事实依据，不能把本地检查视为外部核实。')
  } else if (citations.length === 0) {
    add('citations', '来源编号', `已登记 ${sourceCount} 条来源，但正文没有来源编号；请检查哪些事实需要引用。`, 'warning')
  } else if (invalidCitations.length > 0) {
    add('citations', '来源编号', `发现 ${[...new Set(invalidCitations)].map((number) => `【来源 ${number}】`).join('、')} 不在已登记的 ${sourceCount} 条来源中。`, 'warning')
  } else {
    add('citations', '来源编号', `检测到 ${new Set(citations).size} 个有效来源编号；编号对应的内容和来源可靠性仍需人工核验。`)
  }
  add('logic', '逻辑一致性', '需人工确认观点与论据一致、段落衔接完整。')
  if (options?.archetype && Object.hasOwn(ARTICLE_ARCHETYPES, options.archetype)) {
    const headingCount = text.split(/\r?\n/).filter((line) => /^#{1,3}\s+/.test(line)).length
    add('structure', ARTICLE_ARCHETYPES[options.archetype].label, headingCount >= 2 ? `检测到 ${headingCount} 个小标题；结构是否符合该文章类型仍需人工判断。` : '未检测到足够的小标题；请人工检查结构是否符合所选文章类型。', headingCount >= 2 ? 'review' : 'warning')
  }
  const title = text.split(/\r?\n/).find((line) => /^#\s/.test(line))
  add('title', '标题与正文', title ? '检测到标题行；是否准确概括正文需人工确认。' : '未检测到 Markdown 一级标题，请检查标题与正文是否匹配。', title ? 'review' : 'warning')
  const paragraphs = text.split(/\n\s*\n/)
  const longParagraph = paragraphs.some((paragraph) => paragraph.length > 350)
  add('readability', '移动端可读性', longParagraph ? '发现超过 350 字的段落，建议拆分。' : '未发现超过 350 字的段落。', longParagraph ? 'warning' : 'pass')
  const normalizedParagraphs = paragraphs.map((paragraph) => paragraph.replace(/^#{1,6}\s+/, '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()).filter((paragraph) => paragraph.length >= 20)
  const repeatedParagraphs = normalizedParagraphs.length - new Set(normalizedParagraphs).size
  add('repetition', '重复段落', repeatedParagraphs ? `发现 ${repeatedParagraphs} 段完全重复的长段落，请检查是否因改写或拼接产生重复。` : '未发现完全重复的长段落。', repeatedParagraphs ? 'warning' : 'pass')
  const cliches = ['在当今社会', '随着时代的发展', '综上所述', '总而言之', '众所周知'].filter((phrase) => text.includes(phrase))
  add('cliches', '套话检查', cliches.length ? `发现可酌情精简的套话：${cliches.join('、')}。` : '未发现内置套话词表中的常见词。', cliches.length ? 'warning' : 'pass')
  const absoluteClaims = /(百分之百|100%|绝对有效|保证收益|包治)/.test(text)
  add('claims', '绝对化承诺', absoluteClaims ? '存在绝对化或效果承诺用语，请人工核验并修改。' : '未发现内置词表中的绝对化承诺。', absoluteClaims ? 'warning' : 'pass')
  add('sensitive', '敏感领域', '请人工核验医疗、金融、法律等专业建议、资质与平台规范。')
  add('originality', '原创与引用', '请核实引用来源、授权、个人信息和原创性。')
  if (sourceCount > 0) {
    const reviews = options?.paragraphReviews ?? []
    const pending = reviews.filter((review) => review.status === 'pending').length
    const verified = reviews.filter((review) => review.status === 'verified').length
    const notApplicable = reviews.filter((review) => review.status === 'not-applicable').length
    const unreviewed = Math.max(0, paragraphs.filter((paragraph) => paragraph.trim()).length - reviews.length)
    const outstanding = pending + unreviewed
    add('paragraph-review', '逐段人工核验', outstanding
      ? `仍有 ${outstanding} 段待处理（${pending} 段待核验，${unreviewed} 段未建立记录）；已标记 ${verified} 段已核验、${notApplicable} 段不适用。`
      : `段落处理记录完整：${verified} 段已核验，${notApplicable} 段标记为不适用；请确保记录与原始来源一致。`, outstanding ? 'warning' : 'review')
  }
  add('publish', '发布信息', '请人工检查作者、摘要、封面、图片权利及公众号后台预览。')
  if (options?.length && Object.hasOwn(ARTICLE_LENGTHS, options.length)) {
    const target = ARTICLE_LENGTHS[options.length]
    const outside = characters < Math.floor(target.min * 0.7) || characters > Math.ceil(target.max * 1.3)
    add('length', '篇幅目标', outside ? `当前约 ${characters} 字，所选目标为${target.target}；请结合素材完整度人工判断，不能为凑字数添加无依据内容。` : `当前约 ${characters} 字，所选目标为${target.target}；仍请优先保证内容质量。`, outside ? 'warning' : 'review')
  }
  for (const check of checks) if (check.status === 'warning') issues.push(check.detail)
  return { characters, issues, checks }
}
