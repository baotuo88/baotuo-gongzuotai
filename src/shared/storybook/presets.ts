import type { StorybookSettings } from './types'

// Stable IDs follow the theme manifest; screenshot crops are intentionally not bundled.
export const storybookThemes = [
  { id: 'magical-forest', label: '魔法森林', description: '温暖森林、小兔子、花朵、魔法微光' },
  { id: 'star-adventure', label: '星空探险', description: '小小宇航员、拟人星球、粉蓝梦幻星空' },
  { id: 'dinosaur-world', label: '恐龙世界', description: '友善的小恐龙、史前森林、自然探索' },
  { id: 'princess-castle', label: '公主城堡', description: '粉色童话城堡、花园、梦幻天空' },
  { id: 'ocean-adventure', label: '海底冒险', description: '友善海龟、珊瑚、热带鱼、水下光线' },
  { id: 'kindergarten-diary', label: '幼儿园日记', description: '虚构伙伴的幼儿园温暖日常' },
  { id: 'custom', label: '自定义主题', description: '用虚构场景描述自己的故事主题' },
] as const

export const storybookAgeBands = [
  { id: '0-2', label: '0–2 岁' },
  { id: '3-6', label: '3–6 岁' },
  { id: '6-8', label: '6–8 岁' },
  { id: '9-12', label: '9–12 岁' },
  { id: 'general', label: '一般读者' },
] as const

export const storybookStyles = [
  { id: 'watercolor', label: '温暖水彩' },
  { id: 'colored-pencil', label: '彩铅绘本' },
  { id: 'gouache', label: '柔和水粉' },
  { id: 'paper-cut', label: '趣味剪纸' },
] as const

export const storybookPageCounts = [4, 6, 8, 12, 16, 20] as const

export const defaultStorybookSettings: StorybookSettings = {
  protagonistName: '小星',
  description: '',
  ageBand: '3-6',
  theme: 'magical-forest',
  customTheme: '',
  style: 'watercolor',
  requestedPages: 6,
  textBackendId: '',
  textModel: '',
  imageBackendId: '',
  imageModel: '',
  consistency: 'reference',
  imageUnitPrice: null,
}
