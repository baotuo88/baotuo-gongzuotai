import { useState } from 'react'
import {
  ARTICLE_REVIEW_NOTE_LIMIT,
  ARTICLE_PARAGRAPH_REVIEW_LIMIT,
  ARTICLE_SOURCE_EXCERPT_LIMIT,
  ARTICLE_SOURCE_LIMIT,
  ARTICLE_SOURCE_TITLE_LIMIT,
  ARTICLE_SOURCE_URL_LIMIT,
  getArticleParagraphReviews,
  normalizeArticleSourceUrl,
  type ArticleParagraphReview,
  type ArticleReviewStatus,
  type ArticleSource,
} from '../../../shared/articleEvidence'

const emptySource = { title: '', url: '', excerpt: '' }

export function ArticleSourcesEditor({ sources, disabled, onChange }: {
  sources: ArticleSource[]
  disabled: boolean
  onChange: (sources: ArticleSource[]) => void
}) {
  const [editingId, setEditingId] = useState('')
  const [draft, setDraft] = useState(emptySource)
  const [error, setError] = useState('')

  const reset = () => {
    setEditingId('')
    setDraft(emptySource)
    setError('')
  }

  const save = () => {
    const url = normalizeArticleSourceUrl(draft.url)
    if (!draft.title.trim() || (!draft.excerpt.trim() && !draft.url.trim())) {
      setError('请填写来源名称，并提供链接或原文摘录。')
      return
    }
    if (url === null) {
      setError('请填写有效的 HTTP 或 HTTPS 链接，并移除链接中的账号和密码。')
      return
    }
    if (editingId && !sources.some((source) => source.id === editingId)) {
      reset()
      setError('该来源已被移除，请重新添加。')
      return
    }
    const next: ArticleSource = {
      id: editingId || crypto.randomUUID(),
      title: draft.title.trim(),
      url,
      excerpt: draft.excerpt.trim(),
    }
    onChange(editingId ? sources.map((source) => source.id === editingId ? next : source) : [...sources, next])
    reset()
  }

  return <details className="pa-article-evidence pa-article-sources">
    <summary>文章来源 · {sources.length}/{ARTICLE_SOURCE_LIMIT}</summary>
    <p>保存原文摘录供模型参考，生成时会标注对应来源。链接由你打开核对，更新来源后需要重新确认文章阶段。</p>
    {sources.map((source, index) => <article key={source.id} className="pa-article-source">
      <div className="pa-graphic-section-head">
        <h3>来源 {index + 1} · {source.title}</h3>
        <div className="pa-article-evidence-actions">
          {source.url && <a className="pa-secondary-button" href={source.url} target="_blank" rel="noopener noreferrer">查看原文</a>}
          <button type="button" className="pa-secondary-button" disabled={disabled} onClick={() => {
            setEditingId(source.id)
            setDraft({ title: source.title, url: source.url, excerpt: source.excerpt })
            setError('')
          }}>编辑</button>
          <button type="button" className="pa-secondary-button" disabled={disabled} onClick={() => {
            onChange(sources.filter((item) => item.id !== source.id))
            if (editingId === source.id) reset()
          }}>移除</button>
        </div>
      </div>
      {source.excerpt && <p className="pa-article-source-excerpt">{source.excerpt}</p>}
    </article>)}
    <fieldset disabled={disabled}>
      <legend>{editingId ? '编辑来源' : '添加来源'}</legend>
      <div className="pa-article-source-fields">
        <label className="pa-field"><span>来源名称</span><input value={draft.title} maxLength={ARTICLE_SOURCE_TITLE_LIMIT} onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))} placeholder="文档标题、机构或访谈记录" /></label>
        <label className="pa-field"><span>原文链接（可选）</span><input type="url" value={draft.url} maxLength={ARTICLE_SOURCE_URL_LIMIT} onChange={(event) => setDraft((current) => ({ ...current, url: event.target.value }))} placeholder="https://example.com/article" /></label>
      </div>
      <label className="pa-field"><span>原文摘录（最多 {ARTICLE_SOURCE_EXCERPT_LIMIT} 字）</span><textarea rows={3} value={draft.excerpt} maxLength={ARTICLE_SOURCE_EXCERPT_LIMIT} onChange={(event) => setDraft((current) => ({ ...current, excerpt: event.target.value }))} placeholder="粘贴支持文章事实的原文，便于逐段核对" /></label>
      {error && <p className="pa-graphic-article-warning" role="alert">{error}</p>}
      <div className="pa-article-evidence-actions">
        <button type="button" className="pa-secondary-button" onClick={save} disabled={!editingId && sources.length >= ARTICLE_SOURCE_LIMIT}>{editingId ? '保存来源修改' : '添加来源'}</button>
        {editingId && <button type="button" className="pa-secondary-button" onClick={reset}>取消编辑</button>}
      </div>
    </fieldset>
  </details>
}

const REVIEW_LABELS: Record<ArticleReviewStatus, string> = {
  pending: '未核验',
  verified: '已人工核验',
  'not-applicable': '无需事实核验',
}

export function ArticleParagraphChecks({ text, sources, reviews: savedReviews, disabled, onChange }: {
  text: string
  sources: ArticleSource[]
  reviews: ArticleParagraphReview[]
  disabled: boolean
  onChange: (reviews: ArticleParagraphReview[]) => void
}) {
  const reviews = getArticleParagraphReviews(text, savedReviews, sources)
  const pendingCount = reviews.filter((review) => review.status === 'pending').length
  const verifiedCount = reviews.filter((review) => review.status === 'verified').length

  const updateReview = (index: number, patch: Partial<ArticleParagraphReview>) => {
    const updated = reviews.map((review, i) => i === index ? { ...review, ...patch } : review)
    onChange(getArticleParagraphReviews(text, updated, sources))
  }

  return <section className="pa-article-evidence" aria-label="逐段人工核验">
    <div className="pa-graphic-section-head"><h3>逐段人工核验</h3><span role="status">{pendingCount} 段未核验 · {verifiedCount} 段已核验</span></div>
    <p>对照来源检查数字、引语与事件。关联来源后可标记已人工核验，标题和观点可标记无需事实核验。修改正文或来源会重置核验记录。</p>
    {text.replace(/\r\n?/g, '\n').split(/\n[\t ]*\n/).filter((paragraph) => paragraph.trim()).length > ARTICLE_PARAGRAPH_REVIEW_LIMIT && <p className="pa-graphic-article-warning" role="status">只为前 {ARTICLE_PARAGRAPH_REVIEW_LIMIT} 段保存核验状态，其余段落仍需人工检查。</p>}
    {reviews.map((review, index) => <details className="pa-article-paragraph-review" key={index}>
      <summary><span>段落 {index + 1}</span><span data-status={review.status}>{REVIEW_LABELS[review.status]}</span></summary>
      <p className="pa-article-source-excerpt">{review.paragraph}</p>
      <fieldset disabled={disabled}>
        <legend>关联的依据来源</legend>
        {sources.length === 0 && <p>先在「文章来源」中添加来源及原文摘录。</p>}
        {sources.map((source, sourceIndex) => <label className="pa-article-source-check" key={source.id}>
          <input type="checkbox" checked={review.sourceIds.includes(source.id)} onChange={(event) => {
            const sourceIds = event.target.checked ? [...review.sourceIds, source.id] : review.sourceIds.filter((id) => id !== source.id)
            updateReview(index, { sourceIds, status: 'pending', checkedAt: '' })
          }} />
          <span>来源 {sourceIndex + 1} · {source.title}</span>
        </label>)}
        <label className="pa-field"><span>核验状态</span><select value={review.status} onChange={(event) => {
          const status = event.target.value as ArticleReviewStatus
          updateReview(index, { status, checkedAt: status === 'pending' ? '' : new Date().toISOString() })
        }}>
          <option value="pending">未核验</option>
          <option value="verified" disabled={review.sourceIds.length === 0}>已人工核验</option>
          <option value="not-applicable">无需事实核验</option>
        </select></label>
        <label className="pa-field"><span>核验备注</span><textarea rows={2} maxLength={ARTICLE_REVIEW_NOTE_LIMIT} value={review.note} onChange={(event) => updateReview(index, { note: event.target.value })} placeholder="记录页码、引文位置或无需核验的原因" /></label>
      </fieldset>
      {review.checkedAt && <small>记录于 {new Date(review.checkedAt).toLocaleString('zh-CN')}</small>}
    </details>)}
  </section>
}
