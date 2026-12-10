import { describe, expect, it } from 'vitest'
import type { RawPromptDataset } from './catalog'
import {
  buildCatalog,
  extractGptCategory,
  filterCatalog,
  gptCategories,
  imageCandidates,
  promptPresetOf,
} from './catalog'

function dataset(items: RawPromptDataset['items']): RawPromptDataset {
  return { items }
}

describe('extractGptCategory', () => {
  it('从 description 提取「分类: xxx」', () => {
    expect(extractGptCategory('分类: Photography & Realism\n其他说明')).toBe('Photography & Realism')
  })

  it('无分类标记时返回 undefined', () => {
    expect(extractGptCategory('普通描述')).toBeUndefined()
    expect(extractGptCategory(undefined)).toBeUndefined()
  })
})

describe('buildCatalog', () => {
  it('归一化两个数据集的记录并保留出处与分类', () => {
    const catalog = buildCatalog(
      dataset([
        { id: 1, title: ' 示例一 ', prompts: ['a cat'], model: 'ChatGPT', images: ['images/1.jpeg'], source: { name: '@x', url: 'https://x.com' } },
      ]),
      dataset([
        { id: 2, title: '示例二', prompts: ['a dog'], description: '分类: UI & Interfaces' },
      ]),
    )
    expect(catalog).toHaveLength(2)
    expect(catalog[0]).toMatchObject({
      key: 'prompts:1',
      collection: 'prompts',
      title: '示例一',
      model: 'ChatGPT',
      images: ['images/1.jpeg'],
      source: { name: '@x', url: 'https://x.com' },
    })
    expect(catalog[1]).toMatchObject({
      key: 'gpt-image-2:2',
      collection: 'gpt-image-2',
      category: 'UI & Interfaces',
    })
  })

  it('跳过缺少标题或提示词的记录', () => {
    const catalog = buildCatalog(
      dataset([
        { id: 1, title: '', prompts: ['a'] },
        { id: 2, title: 'b', prompts: [] },
        { id: 3, title: '', prompts: ['   '] },
        { id: 4, title: '有效', prompts: ['ok'] },
      ]),
      undefined,
    )
    expect(catalog).toHaveLength(1)
    expect(catalog[0].id).toBe(4)
  })

  it('空/未定义数据集返回空目录', () => {
    expect(buildCatalog(undefined, undefined)).toEqual([])
  })
})

describe('gptCategories', () => {
  it('按条数降序统计 GPT-Image-2 分类', () => {
    const catalog = buildCatalog(undefined, dataset([
      { id: 1, title: 'a', prompts: ['a'], description: '分类: UI & Interfaces' },
      { id: 2, title: 'b', prompts: ['b'], description: '分类: UI & Interfaces' },
      { id: 3, title: 'c', prompts: ['c'], description: '分类: Other Use Cases' },
      { id: 4, title: 'd', prompts: ['d'] },
    ]))
    expect(gptCategories(catalog)).toEqual([
      { label: 'UI & Interfaces', count: 2 },
      { label: 'Other Use Cases', count: 1 },
    ])
  })
})

describe('filterCatalog', () => {
  const catalog = buildCatalog(
    dataset([
      { id: 1, title: '落日余晖', prompts: ['cinematic sunset over the sea'], model: 'ChatGPT' },
      { id: 2, title: '赛博都市', prompts: ['neon city at night, cinematic'] },
    ]),
    dataset([
      { id: 30, title: '咖啡海报', prompts: ['product poster of a coffee cup'], description: '分类: Posters & Typography' },
      { id: 31, title: 'UI 仪表盘', prompts: ['dashboard interface design'], description: '分类: UI & Interfaces' },
    ]),
  )

  it('关键词分词后全部命中才匹配', () => {
    expect(filterCatalog(catalog, { query: 'cinematic sunset', collection: 'all', category: '' }).map((e) => e.id)).toEqual([1])
    expect(filterCatalog(catalog, { query: 'cinematic', collection: 'all', category: '' }).map((e) => e.id).sort()).toEqual([1, 2])
    expect(filterCatalog(catalog, { query: 'cinematic 不存在词', collection: 'all', category: '' })).toEqual([])
  })

  it('按数据集筛选', () => {
    expect(filterCatalog(catalog, { query: '', collection: 'prompts', category: '' })).toHaveLength(2)
    expect(filterCatalog(catalog, { query: '', collection: 'gpt-image-2', category: '' })).toHaveLength(2)
  })

  it('按 GPT-Image-2 分类筛选', () => {
    expect(filterCatalog(catalog, { query: '', collection: 'gpt-image-2', category: 'UI & Interfaces' }).map((e) => e.id)).toEqual([31])
  })

  it('标题命中即匹配', () => {
    expect(filterCatalog(catalog, { query: '赛博', collection: 'all', category: '' }).map((e) => e.id)).toEqual([2])
  })
})

describe('imageCandidates', () => {
  it('绝对 URL 原样返回', () => {
    expect(imageCandidates(['https://cdn.example.com/a.jpg'], 'https://base.example.com')).toEqual(['https://cdn.example.com/a.jpg'])
    expect(imageCandidates(['data:image/png;base64,xxx'], 'https://base.example.com')).toEqual(['data:image/png;base64,xxx'])
  })

  it('相对路径先缩略图后原图', () => {
    expect(imageCandidates(['images/1145.jpeg'], 'https://base.example.com')).toEqual([
      'https://base.example.com/images/thumbs/images-1145-400.webp',
      'https://base.example.com/images/1145.jpeg',
    ])
  })

  it('去掉开头的斜杠', () => {
    expect(imageCandidates(['/images/a-b.png'], 'https://base.example.com')[1]).toBe('https://base.example.com/images/a-b.png')
  })
})

describe('promptPresetOf', () => {
  it('多段提示词以空行合并', () => {
    const catalog = buildCatalog(dataset([{ id: 1, title: '标题', prompts: ['第一段', '第二段'] }]), undefined)
    expect(promptPresetOf(catalog[0])).toEqual({ title: '标题', text: '第一段\n\n第二段' })
  })
})