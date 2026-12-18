import { describe, expect, it } from 'vitest'
import { ARTICLE_LENGTHS, ARTICLE_VERSION_LIMIT, confirmArticleStage, editArticleStage, emptyArticleWorkflow, inspectArticle, invalidateArticleWorkflow, normalizeArticleWorkflow, parseArticleWorkflow, restoreArticleVersion, saveArticleVersion } from './articleWorkflow'

describe('公众号长文审核状态机', () => {
  it('requires non-empty human confirmation before progressing', () => {
    const state = emptyArticleWorkflow()
    expect(confirmArticleStage(state)).toEqual(state)
    const drafted = editArticleStage(state, 0, '定位草稿')
    const confirmed = confirmArticleStage(drafted)
    expect(confirmed.approved[0]).toBe(true)
    expect(confirmed.stage).toBe(1)
  })

  it('invalidates downstream approvals and marks old outputs for review', () => {
    const allDrafts = { ...emptyArticleWorkflow(), drafts: Array(9).fill('稿') }
    let confirmed = allDrafts as ReturnType<typeof emptyArticleWorkflow>
    for (let i = 0; i < 8; i++) confirmed = confirmArticleStage(confirmed)
    const edited = editArticleStage({ ...confirmed, stage: 2 }, 2, '更新后的观点')
    expect(edited.approved.slice(0, 2)).toEqual([true, true])
    expect(edited.approved.slice(2).every(Boolean)).toBe(false)
    expect(edited.stale.slice(3).every(Boolean)).toBe(true)
    expect(confirmArticleStage(edited).stage).toBe(3)
  })

  it('invalidates the whole chain when input or style changes', () => {
    const state = { ...emptyArticleWorkflow(), drafts: Array(9).fill('draft'), approved: Array(8).fill(true).concat(false), stage: 8 }
    const reset = invalidateArticleWorkflow(state)
    expect(reset.stage).toBe(0)
    expect(reset.approved.every((value) => !value)).toBe(true)
    expect(reset.stale.every(Boolean)).toBe(true)
  })

  it('restores legacy/malformed sessions without trusting impossible approvals', () => {
    expect(parseArticleWorkflow()).toMatchObject({ stage: 0, approved: Array(9).fill(false) })
    const restored = normalizeArticleWorkflow({ stage: 8, drafts: ['fact'], approved: Array(9).fill(true) })
    expect(restored.stage).toBe(1)
    expect(restored.approved.slice(1).every(Boolean)).toBe(false)
    expect(restored.versions).toEqual([])
  })

  it('stores bounded named snapshots only for a confirmed, current article', () => {
    const approved = {
      ...emptyArticleWorkflow(),
      drafts: Array(9).fill('完整文章草稿'),
      approved: Array(8).fill(true).concat(false),
      stage: 8,
    }
    const saved = saveArticleVersion(approved, { id: 'v1', name: '专业版', createdAt: '2026-12-13T00:00:00.000Z' })
    const changed = parseArticleWorkflow(JSON.stringify(invalidateArticleWorkflow(saved)))
    expect(changed.versions).toEqual(saved.versions)
    expect(changed.approved[7]).toBe(false)
    expect(changed.stale[7]).toBe(true)
    expect(saved.versions).toEqual([expect.objectContaining({ id: 'v1', name: '专业版', content: '完整文章草稿', style: 'clear', length: 'standard', archetype: 'explainer' })])
    const unapproved = { ...approved, approved: Array(9).fill(false) }
    expect(saveArticleVersion(unapproved, { id: 'v2', name: '未审核', createdAt: '' })).toBe(unapproved)

    let many = approved
    for (let index = 0; index < ARTICLE_VERSION_LIMIT + 2; index++) {
      many = saveArticleVersion(many, { id: `v${index}`, name: `版本${index}`, createdAt: '2026-12-13T00:00:00.000Z' })
    }
    expect(many.versions).toHaveLength(ARTICLE_VERSION_LIMIT)
    expect(many.versions[0]?.id).toBe('v2')
  })

  it('restores a chosen snapshot as an unapproved draft and normalizes saved history', () => {
    const approved = {
      ...emptyArticleWorkflow(),
      drafts: ['定位', '读者', '观点', '大纲', '标题', '开篇', '初稿', '润色稿 A', '检查结果'],
      approved: Array(8).fill(true).concat(false),
      stage: 8,
    }
    const saved = saveArticleVersion(approved, { id: 'v1', name: '初稿 A', createdAt: '2026-12-13T00:00:00.000Z' })
    const restored = restoreArticleVersion({ ...saved, drafts: saved.drafts.map((draft, index) => index === 7 ? '当前稿 B' : draft) }, 'v1')
    expect(restored.stage).toBe(7)
    expect(restored.drafts[7]).toBe('润色稿 A')
    expect(restored.approved.slice(0, 7)).toEqual(Array(7).fill(true))
    expect(restored.approved[7]).toBe(false)
    expect(restored.stale[8]).toBe(true)
    expect(restoreArticleVersion(saved, 'missing')).toBe(saved)

    const normalized = normalizeArticleWorkflow({ ...saved, versions: [{ id: 'v1', name: 'x', content: '一稿', createdAt: 'bad-date' }, { id: '', content: '无效' }] })
    expect(normalized.versions).toEqual([expect.objectContaining({ id: 'v1', name: 'x', createdAt: '' })])
  })

  it('reports only transparent local copy checks', () => {
    expect(inspectArticle('众所周知，在当今社会这绝对有效【待核实】').issues).toHaveLength(4)
  })

  it('keeps paragraph fact checks tied to unchanged text and available sources', () => {
    const sources = [{ id: 'source-1', title: '公开报告', url: 'https://example.test/report', excerpt: '统计口径说明。' }]
    const reviewed = normalizeArticleWorkflow({
      ...emptyArticleWorkflow(),
      drafts: ['主题', '读者', '观点', '大纲', '标题', '开篇', '初稿', '第一段。\n\n第二段。', '检查'],
      sources,
      paragraphReviews: [
        { paragraph: '第一段。', status: 'verified', sourceIds: ['source-1'], note: '已与报告对照', checkedAt: '2026-12-13T00:00:00.000Z' },
        { paragraph: '第二段。', status: 'verified', sourceIds: ['missing-source'], note: '', checkedAt: '2026-12-13T00:00:00.000Z' },
      ],
    })
    expect(reviewed.paragraphReviews[0]).toMatchObject({ status: 'verified', sourceIds: ['source-1'] })
    expect(reviewed.paragraphReviews[1]).toMatchObject({ status: 'pending', sourceIds: [] })
    expect(normalizeArticleWorkflow({ ...reviewed, drafts: [...reviewed.drafts.slice(0, 7), '新增段落。\n\n第二段。', reviewed.drafts[8]] }).paragraphReviews[0]?.status).toBe('pending')
  })

  it('adds a transparent local warning when selected length or article structure is far off target', () => {
    const short = inspectArticle('一小段合成正文。', { length: 'inDepth', archetype: 'report' })
    expect(short.checks.find((item) => item.id === 'length')).toMatchObject({ status: 'warning' })
    expect(short.checks.find((item) => item.id === 'structure')).toMatchObject({ status: 'warning' })
    const sufficientlyStructured = inspectArticle('# 标题\n\n## 背景\n\n正文\n\n## 结论\n\n结语', { length: 'concise', archetype: 'report' })
    expect(sufficientlyStructured.checks.find((item) => item.id === 'structure')?.detail).toContain('检测到 3 个小标题')
    expect(sufficientlyStructured.checks.find((item) => item.id === 'length')?.detail).toContain(ARTICLE_LENGTHS.concise.target)
  })

  it('checks citation numbers and paragraph review coverage without claiming factual verification', () => {
    const sources = [{ id: 's1', title: '合成公开报告', url: 'https://example.invalid/report', excerpt: '' }]
    const missing = inspectArticle('第一段有公开数据。', { sources })
    expect(missing.checks.find((item) => item.id === 'citations')).toMatchObject({ status: 'warning' })
    expect(missing.checks.find((item) => item.id === 'paragraph-review')).toMatchObject({ status: 'warning' })

    const invalid = inspectArticle('第一段【来源 2】。', { sources })
    expect(invalid.checks.find((item) => item.id === 'citations')?.detail).toContain('不在已登记')

    const reviewed = inspectArticle('第一段【来源 1】。', {
      sources,
      paragraphReviews: [{ paragraph: '第一段【来源 1】。', status: 'verified', sourceIds: ['s1'], note: '', checkedAt: '' }],
    })
    expect(reviewed.checks.find((item) => item.id === 'citations')).toMatchObject({ status: 'review' })
    expect(reviewed.checks.find((item) => item.id === 'paragraph-review')?.detail).toContain('1 段已核验')
  })

  it('flags exact repeated long paragraphs with deterministic local rules', () => {
    const paragraph = '这是一段长度足够用于检测的重复内容，请编辑者核对是否无意复制。'
    const report = inspectArticle(`${paragraph}\n\n${paragraph}`)
    expect(report.checks.find((item) => item.id === 'repetition')).toMatchObject({ status: 'warning' })
  })

  it('round-trips article profile with versions and safely defaults unknown profiles', () => {
    const workflow = { ...emptyArticleWorkflow(), archetype: 'narrative' as const, length: 'concise' as const }
    expect(normalizeArticleWorkflow(workflow)).toMatchObject({ archetype: 'narrative', length: 'concise' })
    expect(normalizeArticleWorkflow({ ...workflow, archetype: 'made-up', length: 'huge' })).toMatchObject({ archetype: 'explainer', length: 'standard' })
  })
})
