import { describe, expect, it } from 'vitest'
import {
  categoryOptions,
  displayTitle,
  filterItems,
  isSafeExternalUrl,
  sourceUrlOf,
  type RawToolWelfareItem,
} from './catalog'

function item(overrides: Partial<RawToolWelfareItem> = {}): RawToolWelfareItem {
  return { slug: 'demo', name: '示例条目', ...overrides }
}

describe('categoryOptions', () => {
  it('按 categoryLabel 聚合计数，忽略缺失项', () => {
    const options = categoryOptions([
      item({ categoryLabel: '云服务' }),
      item({ slug: 'b', categoryLabel: '云服务' }),
      item({ slug: 'c', categoryLabel: '开发者福利' }),
      item({ slug: 'd' }),
    ])
    expect(options).toEqual([
      { label: '云服务', count: 2 },
      { label: '开发者福利', count: 1 },
    ])
  })
})

describe('filterItems', () => {
  const items = [
    item({ name: 'IOPaint', description: 'AI 擦图工具', tags: ['Apache-2.0'] }),
    item({ slug: 'b', name: '夸克扩容', categoryLabel: '云服务' }),
  ]

  it('空关键词返回全部', () => {
    expect(filterItems(items, '')).toHaveLength(2)
    expect(filterItems(items, '   ')).toHaveLength(2)
  })

  it('匹配名称、描述、标签与分类，忽略大小写', () => {
    expect(filterItems(items, 'iopaint')).toHaveLength(1)
    expect(filterItems(items, '擦图')).toHaveLength(1)
    expect(filterItems(items, 'apache')).toHaveLength(1)
    expect(filterItems(items, '云服务')).toHaveLength(1)
    expect(filterItems(items, '不存在')).toHaveLength(0)
  })
})

describe('isSafeExternalUrl', () => {
  it('只放行 http/https 外链', () => {
    expect(isSafeExternalUrl('https://example.com')).toBe(true)
    expect(isSafeExternalUrl('http://example.com/a')).toBe(true)
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeExternalUrl('data:text/html,x')).toBe(false)
    expect(isSafeExternalUrl('')).toBe(false)
    expect(isSafeExternalUrl(undefined)).toBe(false)
  })
})

describe('displayTitle', () => {
  it('优先 title，其次 cardTitle，最后 name', () => {
    expect(displayTitle(item({ title: '完整标题', cardTitle: '卡片标题', name: '名称' }))).toBe('完整标题')
    expect(displayTitle(item({ cardTitle: '卡片标题', name: '名称' }))).toBe('卡片标题')
    expect(displayTitle(item({ name: '名称' }))).toBe('名称')
  })
})

describe('sourceUrlOf', () => {
  it('软件与福利指向各自的独立详情页', () => {
    expect(sourceUrlOf('software', item({ slug: 'iopaint' }))).toBe('https://paipiange.com/software/iopaint.html')
    expect(sourceUrlOf('welfare', item({ slug: 'quark-20t' }))).toBe('https://paipiange.com/welfare/quark-20t.html')
  })

  it('网站有 detailPage 时指向详情页，paipiange 链接优先', () => {
    expect(sourceUrlOf('websites', item({ slug: 'media', detailPage: true }))).toBe('https://paipiange.com/websites/media.html')
    expect(sourceUrlOf('websites', item({ slug: 'mobiledance', url: 'https://paipiange.com/mobiledance/index.html' })))
      .toBe('https://paipiange.com/mobiledance/index.html')
  })

  it('外站收录类网站回退到列表页', () => {
    expect(sourceUrlOf('websites', item({ slug: 'codex-reset', url: 'https://codex-reset.com/zh/' })))
      .toBe('https://paipiange.com/websites/')
  })
})
