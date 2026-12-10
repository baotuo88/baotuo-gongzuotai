import { describe, expect, it } from 'vitest'
import { buildSpreadPairs, computePageTypography, countReadableUnits, resolveLayoutSpec, STORYBOOK_LAYOUTS } from './layout'

describe('storybook unified layout model', () => {
  it('resolves portrait-4x5 and square layouts with consistent dimensions', () => {
    expect(resolveLayoutSpec(undefined)).toEqual(STORYBOOK_LAYOUTS['portrait-4x5'])
    expect(resolveLayoutSpec('square')).toEqual(STORYBOOK_LAYOUTS.square)
    expect(STORYBOOK_LAYOUTS['portrait-4x5'].widthMm).toBe(160)
    expect(STORYBOOK_LAYOUTS['portrait-4x5'].heightMm).toBe(200)
    expect(STORYBOOK_LAYOUTS.square.widthMm).toBe(200)
  })

  it('counts CJK characters and Latin words accurately', () => {
    const zh = countReadableUnits('小星在森林里发现了一只发光的小兔子。')
    expect(zh.cjk).toBe(17)
    expect(zh.words).toBe(0)

    const en = countReadableUnits('Little Star found a glowing bunny in the forest.')
    expect(en.cjk).toBe(0)
    expect(en.words).toBe(9)
    expect(en.totalUnits).toBeGreaterThan(10)
  })

  it('scales font size down and detects overflow with actionable suggestions', () => {
    const short = computePageTypography({ id: 'p1', pageNo: 1, title: '出发', text: '小星背上书包出发了。' }, '3-6', 'portrait-4x5')
    expect(short.overflowed).toBe(false)
    expect(short.fontSizePt).toBe(13.5)

    const longText = '小星沿着金色林间小路一直向前走，看到了许多会唱歌的花朵和发光的萤火虫。'.repeat(8)
    const long = computePageTypography({ id: 'p2', pageNo: 2, title: '很长的一页', text: longText }, '3-6', 'portrait-4x5')
    expect(long.overflowed).toBe(true)
    expect(long.fontSizePt).toBe(10)
    expect(long.suggestion).toContain('第 2 页')
  })

  it('builds spread pairs with cover isolated and story pages paired in order', () => {
    const pages = Array.from({ length: 5 }, (_, i) => ({ pageNo: i }))
    const spreads = buildSpreadPairs(pages)
    expect(spreads).toHaveLength(3)
    expect(spreads[0]).toMatchObject({ isCover: true, left: null, right: { pageNo: 0 } })
    expect(spreads[1]).toMatchObject({ isCover: false, left: { pageNo: 1 }, right: { pageNo: 2 } })
    expect(spreads[2]).toMatchObject({ isCover: false, left: { pageNo: 3 }, right: { pageNo: 4 } })
  })
})
