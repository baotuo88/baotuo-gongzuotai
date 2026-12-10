import { describe, expect, it } from 'vitest'
import {
  CARD_TEXT_MAX_LENGTH,
  PROMPT_TEXT_MAX_LENGTH,
  clampCardText,
  clampPromptText,
  clampText,
  overflowPasteMessage,
  pastedTextLength,
} from './textInputLimits'

describe('textInputLimits', () => {
  it('长文本上限足够容纳提示词库里的长提示词', () => {
    // 提示词库最长提示词约 9,900 字符，旧的 500 / 2000 上限会静默截断粘贴内容。
    expect(PROMPT_TEXT_MAX_LENGTH).toBeGreaterThanOrEqual(10_000)
    expect(CARD_TEXT_MAX_LENGTH).toBeGreaterThanOrEqual(720)
  })

  it('未超限的文本原样保留（不截断粘贴内容）', () => {
    const prompt = '一只橘猫在窗台晒太阳的治愈插画，'.repeat(100)
    expect(clampPromptText(prompt)).toBe(prompt)
    expect(clampCardText('做人最重要的是开心\n第二张图的文字')).toBe('做人最重要的是开心\n第二张图的文字')
  })

  it('超限时截断到上限长度', () => {
    expect(clampPromptText('a'.repeat(PROMPT_TEXT_MAX_LENGTH + 10))).toHaveLength(PROMPT_TEXT_MAX_LENGTH)
    expect(clampCardText('a'.repeat(CARD_TEXT_MAX_LENGTH + 10))).toHaveLength(CARD_TEXT_MAX_LENGTH)
    expect(clampText('abcdef', 3)).toBe('abc')
  })

  it('粘贴长度计算考虑选中文本的替换', () => {
    expect(pastedTextLength({ currentLength: 100, selectedLength: 0, pastedLength: 50 })).toBe(150)
    expect(pastedTextLength({ currentLength: 100, selectedLength: 40, pastedLength: 50 })).toBe(110)
    expect(pastedTextLength({ currentLength: 100, selectedLength: 999, pastedLength: 50 })).toBe(50)
    expect(pastedTextLength({ currentLength: 0, selectedLength: 0, pastedLength: -5 })).toBe(0)
  })

  it('超限提示文案说明未粘贴的字数，未超限时不提示', () => {
    expect(overflowPasteMessage({ max: 100, nextLength: 100 })).toBeNull()
    const message = overflowPasteMessage({ max: 100, nextLength: 160 })
    expect(message).toContain('60')
    expect(message).toContain('未粘贴')
  })
})
