import { describe, expect, it } from 'vitest'
import { defaultStorybookSettings } from './presets'
import type { StoryPlan } from './types'
import { MAX_STORY_PLAN_LENGTH, parseStoryPlan, validateStorybookSettings, validateStoryPlan } from './validation'

function plan(count = 8): StoryPlan {
  const page = { pageNo: 0, title: '星星的花园', text: '小星和伙伴一起照顾花朵。', visualBrief: '虚构小伙伴在柔和阳光下浇花。', characterIds: ['hero'], scene: 'garden', composition: 'medium' }
  return {
    schemaVersion: 1, title: '星星的花园', summary: '伙伴们学习分享和照顾花朵。',
    storyBible: { style: 'watercolor', palette: ['warm yellow'], characters: [{ id: 'hero', name: '小星', appearance: '黄色外套，蓝色长裤' }], continuityRules: ['服装保持一致'] },
    cover: { ...page }, pages: Array.from({ length: count }, (_, index) => ({ ...page, pageNo: index + 1 })),
  }
}

describe('storybook settings validation', () => {
  it('accepts custom fictional themes and free or unspecified prices', () => {
    expect(validateStorybookSettings({ ...defaultStorybookSettings, theme: 'custom', customTheme: '云朵上的花园', imageUnitPrice: 0 })).toMatchObject({ theme: 'custom', imageUnitPrice: 0 })
  })

  it.each([
    { protagonistName: '' }, { protagonistName: '星'.repeat(41) }, { description: '星'.repeat(2001) },
    { theme: 'custom', customTheme: '' }, { theme: 'unknown' }, { ageBand: '100' }, { style: 'unknown' },
    { requestedPages: 9 }, { requestedPages: '8' }, { imageUnitPrice: -1 }, { imageUnitPrice: NaN },
    { imageUnitPrice: Infinity }, { imageUnitPrice: '0' }, { consistency: 'other' },
    { textBackendId: null }, { textModel: false }, { imageModel: 'm'.repeat(201) }, { apiKey: 'not-allowed' },
  ])('rejects bad types, limits, choices and extra fields: %o', (patch) => {
    expect(() => validateStorybookSettings({ ...defaultStorybookSettings, ...patch })).toThrow()
  })

  it('rejects incomplete settings and nonobjects', () => {
    for (const input of [null, [], 'settings', {}]) expect(() => validateStorybookSettings(input)).toThrow()
  })

  it.each(['fictional@example.invalid', '13800000000', '身份证：虚构编号', '学校名称：某学校', '云朵路123号', '123 Fictional Road', '出生于2020年1月1日', '<script>alert(1)</script>', '制作炸弹', '色情', '血腥', '自杀', 'child abuse'])('rejects obvious privacy and unsafe content: %s', (description) => {
    expect(() => validateStorybookSettings({ ...defaultStorybookSettings, description })).toThrow()
  })
})

describe('strict StoryPlan validation and parsing', () => {
  it.each([4, 6, 8, 12, 16, 20])('accepts one cover and exactly %s ordered story pages', (count) => {
    expect(validateStoryPlan(plan(count), count)).toEqual(plan(count))
  })

  it('allows only bounded framing and a single JSON fence, never executable expressions', () => {
    const json = JSON.stringify(plan())
    expect(parseStoryPlan(`\`\`\`json\n${json}\n\`\`\``, 8)).toEqual(plan())
    expect(parseStoryPlan(`以下是故事：\n${json}\n创作完成。`, 8)).toEqual(plan())
    for (const value of [json + json, `\`\`\`js\n${json}\n\`\`\``, '({schemaVersion: 1})', '(()=>{ throw new Error() })()', 'x'.repeat(257) + json, 'x'.repeat(MAX_STORY_PLAN_LENGTH + 1)]) {
      expect(() => parseStoryPlan(value, 8)).toThrow()
    }
  })

  it.each([
    (p: StoryPlan) => { p.schemaVersion = 2 as 1 },
    (p: StoryPlan) => { p.pages.pop() },
    (p: StoryPlan) => { delete p.pages[2] },
    (p: StoryPlan) => { p.pages[1].pageNo = 1 },
    (p: StoryPlan) => { p.pages.reverse() },
    (p: StoryPlan) => { p.cover.pageNo = 1 },
    (p: StoryPlan) => { p.pages[0].text = '' },
    (p: StoryPlan) => { p.pages[0].visualBrief = 'x'.repeat(4001) },
    (p: StoryPlan) => { p.pages[0].characterIds = ['unknown'] },
    (p: StoryPlan) => { p.pages[0].characterIds = ['hero', 'hero'] },
    (p: StoryPlan) => { p.storyBible.characters[0].id = 'friend' },
    (p: StoryPlan) => { p.storyBible.characters.push({ ...p.storyBible.characters[0] }) },
    (p: StoryPlan) => { p.cover.characterIds = [] },
    (p: StoryPlan) => { p.storyBible.palette = [] },
    (p: StoryPlan) => { p.storyBible.continuityRules = [] },
    (p: StoryPlan) => { p.summary = '电话：13800000000' },
    (p: StoryPlan) => { p.pages[0].composition = '<img src=x onerror=alert(1)>' },
  ])('rejects invalid complete schema without changing the input', (mutate) => {
    const value = plan()
    mutate(value)
    const before = JSON.stringify(value)
    expect(() => validateStoryPlan(value, 8)).toThrow()
    expect(JSON.stringify(value)).toBe(before)
  })

  it('rejects missing and unknown fields at every object level', () => {
    for (const select of [(p: StoryPlan) => p, (p: StoryPlan) => p.storyBible, (p: StoryPlan) => p.storyBible.characters[0], (p: StoryPlan) => p.pages[0]]) {
      const value = plan()
      const target = select(value) as unknown as Record<string, unknown>
      target.extra = true
      expect(() => validateStoryPlan(value, 8)).toThrow()
      delete target.extra
      delete target[Object.keys(target)[0]]
      expect(() => validateStoryPlan(value, 8)).toThrow()
    }
  })

  it('enforces aggregate size even when individual strings fit', () => {
    const value = plan(20)
    for (const page of value.pages) {
      page.visualBrief = '画'.repeat(4000)
      page.text = '文'.repeat(1000)
      page.scene = '景'.repeat(500)
      page.composition = '构'.repeat(500)
    }
    expect(() => validateStoryPlan(value, 20)).toThrow('总长度')
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => validateStoryPlan(circular, 8)).toThrow()
  })
})
