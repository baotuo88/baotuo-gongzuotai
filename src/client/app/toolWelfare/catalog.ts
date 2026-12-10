/**
 * 工具羊毛数据层：三个数据集（免费工具/有趣的网站/福利羊毛）的原始类型、
 * 搜索过滤、分类聚合与外链校验等纯函数。
 * 数据集由 scripts/sync-tool-welfare.mjs 同步，见 datasets/manifest.json。
 */

export type ToolTab = 'software' | 'websites' | 'welfare'

export const TAB_LABELS: Record<ToolTab, string> = {
  software: '免费工具',
  websites: '有趣的网站',
  welfare: '福利羊毛',
}

export interface RawSoftwareItem {
  slug: string
  date?: string
  name: string
  title?: string
  cardTitle?: string
  description?: string
  kicker?: string
  tags?: string[]
  website?: string
  github?: string
  warning?: string
  body?: string
  [key: string]: unknown
}

export interface RawWebsiteItem {
  slug: string
  name: string
  title?: string
  url?: string
  detailPage?: boolean
  description?: string
  tags?: string[]
  category?: string
  categoryLabel?: string
  visualLabel?: string
  date?: string
  kicker?: string
  lede?: string
  featuredSites?: { name?: string; url?: string; description?: string; [key: string]: unknown }[]
  bodyMarkdown?: string
  forumPosts?: unknown[]
  [key: string]: unknown
}

export interface RawWelfareItem {
  slug: string
  name: string
  title?: string
  description?: string
  category?: string
  categoryLabel?: string
  visualLabel?: string
  value?: string
  level?: string
  deadline?: string
  date?: string
  updated?: string
  tags?: string[]
  kicker?: string
  notice?: { label?: string; text?: string }
  lede?: string
  sections?: { heading: string; paragraphs?: string[]; [key: string]: unknown }[]
  offers?: { name?: string; url?: string; note?: string; [key: string]: unknown }[]
  claimSteps?: string[]
  cautions?: string[]
  faq?: { q?: string; a?: string }[]
  [key: string]: unknown
}

/** 三类数据集的公共形态：同步脚本生成的数据模块统一声明为该类型。 */
export type RawToolWelfareItem = RawSoftwareItem | RawWebsiteItem | RawWelfareItem

export interface DatasetManifest {
  generatedAt: string
  source: { kind: 'local' | 'online'; path?: string; url?: string }
  datasets: Record<ToolTab, { file: string; count: number }>
}

/** 分类聚合结果：仅 websites/welfare 数据集带 categoryLabel。 */
export interface CategoryOption {
  label: string
  count: number
}

function categoryLabelOf(item: RawToolWelfareItem): string {
  const label = (item as RawWebsiteItem | RawWelfareItem).categoryLabel
  return typeof label === 'string' ? label : ''
}

/** 按出现频次聚合分类（用于筛选 chips）。 */
export function categoryOptions(items: RawToolWelfareItem[]): CategoryOption[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    const label = categoryLabelOf(item)
    if (label) counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count }))
}

function searchTextOf(item: RawToolWelfareItem): string {
  return [
    item.name,
    item.title ?? '',
    item.description ?? '',
    categoryLabelOf(item),
    (item as RawSoftwareItem).cardTitle ?? '',
    (item as RawSoftwareItem).kicker ?? '',
    ...(Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string') : []),
  ].join(' ').toLowerCase()
}

/** 关键词过滤：匹配名称、标题、描述、分类与标签。 */
export function filterItems(items: RawToolWelfareItem[], query: string): RawToolWelfareItem[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return items
  return items.filter((item) => searchTextOf(item).includes(needle))
}

/** 只放行 http/https 外链，拦截 javascript: 等危险协议。 */
export function isSafeExternalUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim())
}

/**
 * 拍片哥官网原文地址。
 * 软件/福利每条都有独立详情页；网站有 detailPage 或有 paipiange.com 链接时用专属页，
 * 其余外站收录类回退到「有趣的网站」列表页。
 */
export function sourceUrlOf(tab: ToolTab, item: RawToolWelfareItem): string {
  const slug = item.slug
  if (tab === 'software') return `https://paipiange.com/software/${slug}.html`
  if (tab === 'welfare') return `https://paipiange.com/welfare/${slug}.html`
  const website = item as RawWebsiteItem
  if (isSafeExternalUrl(website.url) && /^https?:\/\/(www\.)?paipiange\.com\//i.test(website.url)) {
    return website.url.trim()
  }
  if (website.detailPage) return `https://paipiange.com/websites/${slug}.html`
  return 'https://paipiange.com/websites/'
}

export function displayTitle(item: RawToolWelfareItem): string {
  return (item.title ?? (item as RawSoftwareItem).cardTitle ?? item.name).trim() || item.name
}
