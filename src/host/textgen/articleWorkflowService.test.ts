import { describe, expect, it } from 'vitest'
import { articleStagePrompts, validateArticleStageInput } from './articleWorkflowService'

const valid = { stage: 0, topic: '合成主题', sourceText: '匿名虚构素材', previousDrafts: [], backendId: 'backend-test', style: 'warm' }

describe('公众号长文阶段输入与提示词', () => {
  it('accepts a valid saved-backend request and composes a bounded style prompt', () => {
    const input = validateArticleStageInput(valid)
    const prompt = articleStagePrompts(input)
    expect(prompt.system).toContain('温暖自然')
    expect(prompt.user).toContain('匿名虚构素材')
    const cited = articleStagePrompts(input, [{ id: 'reference-1', title: '虚构报告', url: '', excerpt: '报告摘录' }])
    expect(cited.user).toContain('报告摘录')
    expect(cited.system).toContain('【来源 1】')
    expect(prompt.system).toContain('目标篇幅：约 1,500–2,500 个汉字')
    expect(prompt.user).toContain('解释说明')
  })

  it.each([
    [{ ...valid, stage: 9 }, '创作阶段无效'],
    [{ ...valid, sourceText: '' }, '真实素材'],
    [{ ...valid, previousDrafts: ['unconfirmed'] }, '前序阶段'],
    [{ ...valid, baseUrl: 'https://example.invalid' }, '不要在生成请求中提交凭证'],
    [{ ...valid, style: 'unknown' }, '写作风格无效'],
    [{ ...valid, styleInstruction: 'x'.repeat(4001) }, '最多 4000 字'],
    [{ ...valid, length: 'unbounded' }, '文章篇幅选项无效'],
    [{ ...valid, archetype: 'invented' }, '文章类型选项无效'],
  ])('rejects invalid or credential-bearing input', (input, message) => {
    expect(() => validateArticleStageInput(input)).toThrow(message)
  })
})
