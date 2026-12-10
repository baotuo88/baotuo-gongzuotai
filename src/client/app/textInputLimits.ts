/**
 * 长文本输入框的统一长度约束。
 *
 * 背景：提示词库最长的一条约 9,900 字符，早前多个输入框把上限设在
 * 300 / 500 / 720 / 2000，粘贴时会被浏览器静默截断，用户看到的就是
 * 「提示词 / 文案粘贴不全」。这里统一给出上限与工具函数，供各输入框共用：
 * 输入框显式展示字数、超限时 toast 说明被省略了多少字。
 */

/** 生图提示词、模板文案等可整段粘贴的长文本上限。 */
export const PROMPT_TEXT_MAX_LENGTH = 20_000

/** 图片内文字上限（一张图的文字量有限，但仍留足多图换行排版的余量）。 */
export const CARD_TEXT_MAX_LENGTH = 4_000

/** 通用截断：超过上限时保留前 max 个字符。 */
export function clampText(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}

/** 按长文本上限截断（生图提示词、模板文案）。 */
export function clampPromptText(value: string): string {
  return clampText(value, PROMPT_TEXT_MAX_LENGTH)
}

/** 按图片内文字上限截断。 */
export function clampCardText(value: string): string {
  return clampText(value, CARD_TEXT_MAX_LENGTH)
}

/** 计算「粘贴后」的总长度，用于判断是否会触达上限。 */
export function pastedTextLength(input: {
  currentLength: number
  selectedLength: number
  pastedLength: number
}): number {
  const kept = Math.max(0, input.currentLength - Math.max(0, input.selectedLength))
  return kept + Math.max(0, input.pastedLength)
}

/** 超限时的提示文案；未超限返回 null。 */
export function overflowPasteMessage(input: { max: number; nextLength: number }): string | null {
  if (input.nextLength <= input.max) return null
  const dropped = input.nextLength - input.max
  return `内容超过 ${input.max.toLocaleString()} 字上限，末尾 ${dropped.toLocaleString()} 字未粘贴`
}
