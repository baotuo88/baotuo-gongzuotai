import {
  Article,
  ArticleMedium,
  BookOpen,
  ChartBar,
  ClockCounterClockwise,
  Fire,
  FolderOpen,
  Gift,
  House,
  ImageSquare,
  Info,
  Lightbulb,
  Palette,
  PaperPlaneTilt,
  Quotes,
  Sparkle,
  TextAa,
  VideoCamera,
} from '@phosphor-icons/react'
import type { ComponentType } from 'react'

export type PageId =
  | 'home'
  | 'create'
  | 'graphic'
  | 'storybook'
  | 'comic'
  | 'templates'
  | 'assets'
  | 'analytics'
  | 'publish'
  | 'inspiration'
  | 'prompts'
  | 'tools'
  | 'history'
  | 'about'
  | 'settings'

export type StudioId = 'article' | 'image' | 'video' | 'headline' | 'marketing' | 'xiaohongshu' | 'graphic' | 'storybook' | 'comic'

export type IconComponent = ComponentType<{
  size?: number | string
  weight?: 'thin' | 'light' | 'regular' | 'bold' | 'fill' | 'duotone'
  'aria-hidden'?: boolean | 'true' | 'false'
}>

export interface NavItem {
  id: PageId
  label: string
  icon: IconComponent
  group: 'create' | 'assets' | 'discover'
  matchPages?: PageId[]
}

export interface SubTabItem {
  id: PageId
  label: string
}

export const navGroupLabels: Record<NavItem['group'], string> = {
  create: '创作',
  assets: '资源与资产',
  discover: '运营与发现',
}

export const subTabGroups: ReadonlyArray<ReadonlyArray<SubTabItem>> = [
  [
    { id: 'templates', label: '模板中心' },
    { id: 'prompts', label: '提示词库' },
    { id: 'inspiration', label: '灵感中心' },
  ],
  [
    { id: 'history', label: '创作记录' },
    { id: 'assets', label: '素材库' },
  ],
  [
    { id: 'publish', label: '发布管理' },
    { id: 'analytics', label: '数据分析' },
  ],
]

export function getSubTabsForPage(page: PageId): ReadonlyArray<SubTabItem> | null {
  return subTabGroups.find((group) => group.some((item) => item.id === page)) ?? null
}

export interface QuickAction {
  id: StudioId
  title: string
  description: string
  icon: IconComponent
  category: string
  art: 'river' | 'court' | 'blossom' | 'night'
}

export const navigation: NavItem[] = [
  { id: 'home', label: '首页', icon: House, group: 'create' },
  { id: 'create', label: 'AI 创作', icon: Sparkle, group: 'create' },
  { id: 'graphic', label: '公众号创作', icon: ArticleMedium, group: 'create' },
  { id: 'comic', label: '手绘漫画', icon: Palette, group: 'create' },
  { id: 'storybook', label: '专属童话书', icon: BookOpen, group: 'create' },
  { id: 'templates', label: '模板与提示词', icon: TextAa, group: 'assets', matchPages: ['templates', 'prompts', 'inspiration'] },
  { id: 'history', label: '作品与素材', icon: FolderOpen, group: 'assets', matchPages: ['history', 'assets'] },
  { id: 'publish', label: '发布与数据', icon: PaperPlaneTilt, group: 'discover', matchPages: ['publish', 'analytics'] },
  { id: 'tools', label: '工具羊毛', icon: Gift, group: 'discover' },
]

export const quickActions: QuickAction[] = [
  {
    id: 'comic',
    title: '手绘漫画',
    description: '文字/图片/图文一键变中文手绘漫画',
    icon: Palette,
    category: '热门推荐',
    art: 'blossom',
  },
  {
    id: 'storybook',
    title: '照片变童话书',
    description: '从照片或虚构角色写一本故事',
    icon: BookOpen,
    category: '热门推荐',
    art: 'court',
  },
  {
    id: 'article',
    title: 'AI 文章生成',
    description: '一键生成高质量文章',
    icon: Article,
    category: '文章创作',
    art: 'court',
  },
  {
    id: 'image',
    title: 'AI 图片生成',
    description: '描述即出精美画面',
    icon: ImageSquare,
    category: '图片生成',
    art: 'river',
  },
  {
    id: 'graphic',
    title: '公众号创作',
    description: '长文写作、图文分镜与公众号草稿同步',
    icon: ArticleMedium,
    category: '文章创作',
    art: 'blossom',
  },
  {
    id: 'video',
    title: 'AI 视频生成',
    description: '本机渲染 AI 动画短片',
    icon: VideoCamera,
    category: '视频创作',
    art: 'night',
  },
  {
    id: 'headline',
    title: '爆款标题',
    description: '轻松打造高点击标题',
    icon: Fire,
    category: '热门推荐',
    art: 'blossom',
  },
  {
    id: 'marketing',
    title: '营销文案',
    description: '聚焦卖点与行动号召',
    icon: TextAa,
    category: '营销文案',
    art: 'court',
  },
  {
    id: 'xiaohongshu',
    title: '小红书笔记',
    description: '自然口吻与结构化种草',
    icon: Sparkle,
    category: '小红书笔记',
    art: 'river',
  },
]

export const categoryPills = [
  '热门推荐',
  '文章创作',
  '图片生成',
  '视频创作',
  '营销文案',
  '小红书笔记',
]

export const inspirations = [
  {
    eyebrow: '春日灵感',
    title: '春日花影，古风美文',
    description: '描绘一幅唯美的春日画卷，融合落樱、楼阁与微风的东方诗意。',
    art: 'blossom' as const,
  },
  {
    eyebrow: '品牌灵感',
    title: '把产品故事拍成一幕电影',
    description: '从人物、冲突与转折出发，为品牌构建可传播的短片叙事。',
    art: 'night' as const,
  },
  {
    eyebrow: '城市灵感',
    title: '一座城的清晨与烟火',
    description: '用生活化镜头描绘城市醒来的片刻，适合作为纪录短片提案。',
    art: 'river' as const,
  },
]

export const pageMeta: Record<PageId, { title: string; description: string }> = {
  home: { title: '首页', description: '创作入口、灵感与模板' },
  create: { title: 'AI 创作', description: '选择适合内容目标的创作方式' },
  graphic: { title: '公众号创作', description: '多页图文分镜工作台' },
  storybook: { title: '专属童话书', description: '角色确认、故事分镜与逐页插画' },
  comic: { title: '手绘漫画', description: '把文字、图片、图文一键变成中文漫画与发布文案' },
  templates: { title: '模板中心', description: '选用创作模板，按字段快速生成内容' },
  assets: { title: '素材库', description: '统一管理图片、文字、提示词与文件' },
  analytics: { title: '数据分析', description: '查看本地创作趋势与类型分布' },
  publish: { title: '发布管理', description: '整理待发布内容与本地导出记录' },
  inspiration: { title: '灵感中心', description: '从主题池快速进入创作' },
  prompts: { title: '提示词库', description: '浏览精选图片提示词，复制或带入图像工作台' },
  tools: { title: '工具羊毛', description: '免费工具、有趣网站与福利羊毛精选' },
  history: { title: '创作记录', description: '搜索、恢复与继续编辑本地内容' },
  about: { title: '关于', description: '关于宝拓 AI 创作工作台：产品定位、内容来源与责任声明' },
  settings: { title: '设置中心', description: '配置模型、存储、主题与模板' },
}
