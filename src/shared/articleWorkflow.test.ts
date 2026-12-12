import { describe, expect, it } from 'vitest'
import { confirmArticleStage, editArticleStage, emptyArticleWorkflow, inspectArticle, invalidateArticleWorkflow, normalizeArticleWorkflow, parseArticleWorkflow } from './articleWorkflow'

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
  })

  it('reports only transparent local copy checks', () => {
    expect(inspectArticle('众所周知，在当今社会这绝对有效【待核实】').issues).toHaveLength(4)
  })
})
