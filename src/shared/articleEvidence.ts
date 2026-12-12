export const ARTICLE_SOURCE_LIMIT = 20
export const ARTICLE_SOURCE_TITLE_LIMIT = 200
export const ARTICLE_SOURCE_URL_LIMIT = 2000
export const ARTICLE_SOURCE_EXCERPT_LIMIT = 2000
export const ARTICLE_REVIEW_NOTE_LIMIT = 500
export const ARTICLE_PARAGRAPH_REVIEW_LIMIT = 500

export interface ArticleSource {
  id: string
  title: string
  url: string
  excerpt: string
}

export type ArticleReviewStatus = 'pending' | 'verified' | 'not-applicable'

export interface ArticleParagraphReview {
  paragraph: string
  status: ArticleReviewStatus
  sourceIds: string[]
  note: string
  checkedAt: string
}

/** Empty URLs support offline documents. Credentials and executable URLs are rejected. */
export function normalizeArticleSourceUrl(value: string): string | null {
  const text = value.trim()
  if (!text) return ''
  if (text.length > ARTICLE_SOURCE_URL_LIMIT) return null
  try {
    const url = new URL(text)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

export function normalizeArticleSources(value: unknown): ArticleSource[] {
  if (!Array.isArray(value)) return []
  const sources: ArticleSource[] = []
  const ids = new Set<string>()
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const source = raw as Partial<ArticleSource>
    if (typeof source.id !== 'string' || !source.id.trim() || source.id.length > 120 || ids.has(source.id)) continue
    if (typeof source.title !== 'string' || !source.title.trim()) continue
    const url = normalizeArticleSourceUrl(typeof source.url === 'string' ? source.url : '')
    if (url === null) continue
    sources.push({
      id: source.id,
      title: source.title.trim().slice(0, ARTICLE_SOURCE_TITLE_LIMIT),
      url,
      excerpt: typeof source.excerpt === 'string' ? source.excerpt.trim().slice(0, ARTICLE_SOURCE_EXCERPT_LIMIT) : '',
    })
    ids.add(source.id)
    if (sources.length === ARTICLE_SOURCE_LIMIT) break
  }
  return sources
}

/** A review belongs to one exact paragraph at its saved position and existing sources. */
export function getArticleParagraphReviews(text: string, value: unknown, sources: ArticleSource[]): ArticleParagraphReview[] {
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n[\t ]*\n/).map((paragraph) => paragraph.trim()).filter(Boolean).slice(0, ARTICLE_PARAGRAPH_REVIEW_LIMIT)
  const sourceIds = new Set(sources.map((source) => source.id))
  return paragraphs.map((paragraph, index) => {
    const raw = Array.isArray(value) ? value[index] : undefined
    const saved = raw && typeof raw === 'object' && !Array.isArray(raw) && raw.paragraph === paragraph
      ? raw as Partial<ArticleParagraphReview>
      : undefined
    const linkedIds = Array.isArray(saved?.sourceIds)
      ? [...new Set(saved.sourceIds.filter((id): id is string => typeof id === 'string' && sourceIds.has(id)))]
      : []
    let status: ArticleReviewStatus = 'pending'
    if (saved?.status === 'not-applicable') status = 'not-applicable'
    if (saved?.status === 'verified' && linkedIds.length > 0) status = 'verified'
    const checkedAt = status !== 'pending' && typeof saved?.checkedAt === 'string' && Number.isFinite(Date.parse(saved.checkedAt))
      ? new Date(saved.checkedAt).toISOString()
      : ''
    return {
      paragraph,
      status,
      sourceIds: linkedIds,
      note: typeof saved?.note === 'string' ? saved.note.slice(0, ARTICLE_REVIEW_NOTE_LIMIT) : '',
      checkedAt,
    }
  })
}

export function articleWithSourceReferences(text: string, sources: ArticleSource[]): string {
  if (!sources.length) return text.trim()
  const references = sources.map((source, index) => {
    const title = source.title.replace(/[\r\n]/g, ' ')
    return `- 【来源 ${index + 1}】${title}${source.url ? ` — ${source.url}` : '（线下资料）'}`
  })
  return `${text.trim()}\n\n## 参考来源\n\n${references.join('\n')}`
}
