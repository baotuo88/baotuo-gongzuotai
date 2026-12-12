import { describe, expect, it } from 'vitest'
import { articleWithSourceReferences, getArticleParagraphReviews, normalizeArticleSourceUrl, normalizeArticleSources } from './articleEvidence'

describe('公众号文章来源与逐段核验', () => {
  it('accepts public web links and offline excerpts while rejecting credentials and executable protocols', () => {
    expect(normalizeArticleSourceUrl(' https://example.test/report ')).toBe('https://example.test/report')
    expect(normalizeArticleSourceUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeArticleSourceUrl('https://user:password@example.test/')).toBeNull()
    expect(normalizeArticleSourceUrl('')).toBe('')
  })

  it('bounds sources and keeps each review attached to exact text and an existing source', () => {
    const sources = normalizeArticleSources([
      { id: 'one', title: '公开报告', url: 'https://example.test/report', excerpt: '原文摘录' },
      { id: 'two', title: '无效来源', url: 'javascript:alert(1)', excerpt: '' },
    ])
    expect(sources).toHaveLength(1)
    const reviews = getArticleParagraphReviews('第一段\n\n第二段', [
      { paragraph: '第一段', status: 'verified', sourceIds: ['one'], note: '对照完成', checkedAt: '2026-12-13T00:00:00.000Z' },
      { paragraph: '第二段旧文本', status: 'not-applicable', sourceIds: [], note: '', checkedAt: '2026-12-13T00:00:00.000Z' },
    ], sources)
    expect(reviews[0]).toMatchObject({ status: 'verified', sourceIds: ['one'] })
    expect(reviews[1]).toMatchObject({ paragraph: '第二段', status: 'pending' })
    expect(articleWithSourceReferences('文章正文', sources)).toContain('【来源 1】公开报告')
  })
})
