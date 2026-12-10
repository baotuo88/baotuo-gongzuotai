import { describe, expect, it } from 'vitest'
import promptsData from './datasets/prompts.data'
import gptImage2Data from './datasets/gpt-image-2.data'
import manifest from './datasets/manifest.json'
import { buildCatalog, gptCategories } from './catalog'

describe('提示词库数据集', () => {
  it('条数与 manifest 一致且不低于基准', () => {
    expect(promptsData.items.length).toBe(manifest.prompts.count)
    expect(gptImage2Data.items.length).toBe(manifest.gptImage2.count)
    expect(promptsData.items.length).toBeGreaterThanOrEqual(1145)
    expect(gptImage2Data.items.length).toBeGreaterThanOrEqual(541)
  })

  it('每条记录都有标题和至少一段非空提示词', () => {
    for (const item of [...promptsData.items, ...gptImage2Data.items]) {
      expect(item.title.trim().length, `id=${String(item.id)} 缺少标题`).toBeGreaterThan(0)
      expect(item.prompts.length, `id=${String(item.id)} 缺少提示词`).toBeGreaterThan(0)
      expect(item.prompts.some((text) => text.trim().length > 0)).toBe(true)
    }
  })

  it('归一化后不丢失记录', () => {
    const catalog = buildCatalog(promptsData, gptImage2Data)
    expect(catalog.length).toBe(manifest.prompts.count + manifest.gptImage2.count)
  })

  it('GPT-Image-2 分类统计有效覆盖案例记录', () => {
    const catalog = buildCatalog(promptsData, gptImage2Data)
    const total = gptCategories(catalog).reduce((sum, item) => sum + item.count, 0)
    expect(total).toBeLessThanOrEqual(gptImage2Data.items.length)
    expect(total).toBeGreaterThan(0)
  })

  it('manifest 不记录本机绝对路径', () => {
    expect(manifest.source.path ?? '').not.toMatch(/^[A-Za-z]:[\\/]/)
    expect(manifest.source.path ?? '').not.toMatch(/[\\/]code[\\/]/i)
  })
})