import type { StorybookLayoutId, StorybookPageRecord } from './types'

export interface StorybookLayoutSpec {
  id: StorybookLayoutId
  label: string
  widthMm: number
  heightMm: number
  marginMm: number
  aspectRatio: number
  imageHeightRatio: number
  baseFontPt: number
  minFontPt: number
  lineHeight: number
  maxTextUnits: number
}

export const STORYBOOK_LAYOUTS: Record<StorybookLayoutId, StorybookLayoutSpec> = {
  'portrait-4x5': {
    id: 'portrait-4x5',
    label: '4:5 竖版 (160×200mm)',
    widthMm: 160,
    heightMm: 200,
    marginMm: 10,
    aspectRatio: 0.8,
    imageHeightRatio: 0.68,
    baseFontPt: 13.5,
    minFontPt: 10,
    lineHeight: 1.75,
    maxTextUnits: 180,
  },
  square: {
    id: 'square',
    label: '方形画册 (200×200mm)',
    widthMm: 200,
    heightMm: 200,
    marginMm: 10,
    aspectRatio: 1,
    imageHeightRatio: 0.66,
    baseFontPt: 13.5,
    minFontPt: 10,
    lineHeight: 1.75,
    maxTextUnits: 230,
  },
}

export const AGE_BAND_WORD_RANGES: Record<string, { min: number; max: number; label: string }> = {
  '0-2': { min: 5, max: 20, label: '约 5–20 字' },
  '3-6': { min: 20, max: 70, label: '约 20–70 字' },
  '6-8': { min: 40, max: 90, label: '约 40–90 字' },
  '9-12': { min: 60, max: 140, label: '约 60–140 字' },
  general: { min: 20, max: 160, label: '约 20–160 字' },
}

export function resolveLayoutSpec(layoutId?: StorybookLayoutId): StorybookLayoutSpec {
  return STORYBOOK_LAYOUTS[layoutId === 'square' ? 'square' : 'portrait-4x5']
}

/** Count readable CJK characters plus Latin words for layout and age-band hints. */
export function countReadableUnits(text: string): { cjk: number; words: number; totalUnits: number } {
  const trimmed = text.trim()
  if (!trimmed) return { cjk: 0, words: 0, totalUnits: 0 }
  const cjkMatches = trimmed.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? []
  const withoutCjk = trimmed.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ')
  const wordMatches = withoutCjk.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) ?? []
  const cjk = cjkMatches.length
  const words = wordMatches.length
  // A Latin word occupies roughly 1.8 CJK-em width on average.
  const totalUnits = Math.ceil(cjk + words * 1.8)
  return { cjk, words, totalUnits }
}

export interface PageTypographyCheck {
  pageId: string
  pageNo: number
  title: string
  cjk: number
  words: number
  totalUnits: number
  fontSizePt: number
  maxCapacity: number
  recommendedRange: { min: number; max: number; label: string }
  exceedsAgeRange: boolean
  overflowed: boolean
  suggestion: string | null
}

/** Shared typography and overflow calculation used by both editor preview and PDF/HTML export. */
export function computePageTypography(
  page: Pick<StorybookPageRecord, 'id' | 'pageNo' | 'title' | 'text'>,
  ageBand: string,
  layoutId?: StorybookLayoutId,
  secondaryText?: string,
): PageTypographyCheck {
  const spec = resolveLayoutSpec(layoutId)
  const primary = countReadableUnits(page.text)
  const secondary = secondaryText ? countReadableUnits(secondaryText) : { cjk: 0, words: 0, totalUnits: 0 }
  const lineBreakPenalty = ((page.text.match(/\n/g)?.length ?? 0) + (secondaryText?.match(/\n/g)?.length ?? 0)) * 14
  const effectiveUnits = primary.totalUnits + secondary.totalUnits + lineBreakPenalty
  const capacity = page.pageNo === 0 ? Math.round(spec.maxTextUnits * 0.55) : spec.maxTextUnits
  const range = AGE_BAND_WORD_RANGES[ageBand] ?? AGE_BAND_WORD_RANGES['3-6']

  let fontSizePt = spec.baseFontPt
  if (effectiveUnits > capacity * 0.65) {
    const ratio = (effectiveUnits - capacity * 0.65) / Math.max(1, capacity * 0.35)
    fontSizePt = Math.max(spec.minFontPt, Number((spec.baseFontPt - ratio * (spec.baseFontPt - spec.minFontPt)).toFixed(1)))
  }

  const overflowed = effectiveUnits > capacity
  const exceedsAgeRange = page.pageNo > 0 && primary.totalUnits > range.max
  const pageLabel = page.pageNo === 0 ? '封面' : `第 ${page.pageNo} 页`
  let suggestion: string | null = null
  if (overflowed) {
    suggestion = `${pageLabel}文字超出 ${spec.label} 安全排版容量（当前约 ${effectiveUnits} 单位 / 上限 ${capacity}），建议精简文字或拆分页面以免导出截断。`
  } else if (exceedsAgeRange) {
    suggestion = `${pageLabel}字数略高于 ${ageBand} 岁建议范围（${range.label}），可按需精简。`
  }

  return {
    pageId: page.id,
    pageNo: page.pageNo,
    title: page.title,
    cjk: primary.cjk,
    words: primary.words,
    totalUnits: effectiveUnits,
    fontSizePt,
    maxCapacity: capacity,
    recommendedRange: range,
    exceedsAgeRange,
    overflowed,
    suggestion,
  }
}

export interface SpreadPair<T extends { pageNo: number }> {
  index: number
  left: T | null
  right: T | null
  isCover: boolean
}

/** Group pages into display spreads: cover stands alone, then (1,2), (3,4)... without changing page order. */
export function buildSpreadPairs<T extends { pageNo: number }>(pages: readonly T[]): SpreadPair<T>[] {
  const ordered = [...pages].sort((a, b) => a.pageNo - b.pageNo)
  const spreads: SpreadPair<T>[] = []
  let idx = 0
  let cursor = 0
  if (ordered[0]?.pageNo === 0) {
    spreads.push({ index: idx++, left: null, right: ordered[0], isCover: true })
    cursor = 1
  }
  while (cursor < ordered.length) {
    const left = ordered[cursor] ?? null
    const right = ordered[cursor + 1] ?? null
    spreads.push({ index: idx++, left, right, isCover: false })
    cursor += 2
  }
  return spreads
}
