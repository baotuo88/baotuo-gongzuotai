/** Built-in, server-validated WeChat article themes. No user-provided CSS is accepted. */
export const WECHAT_ARTICLE_THEMES = {
  classic: {
    label: '暖棕金', accent: '#8c5a2b', secondary: '#6b4523', muted: '#aa8b68',
    text: '#3a2a1a', background: '#fffdf9', quoteBackground: '#f7efe4', border: '#eadbc5',
    font: "'Songti SC','STSong','SimSun',serif", align: 'justify',
  },
  editorial: {
    label: '清爽蓝灰', accent: '#315b73', secondary: '#486a7d', muted: '#8097a5',
    text: '#263746', background: '#fbfdfe', quoteBackground: '#edf4f7', border: '#d9e5ea',
    font: "'PingFang SC','Microsoft YaHei',sans-serif", align: 'left',
  },
  botanical: {
    label: '自然青绿', accent: '#426a4f', secondary: '#58745e', muted: '#829888',
    text: '#2f3c32', background: '#fcfdf9', quoteBackground: '#eff4eb', border: '#dfe8d8',
    font: "'Songti SC','STSong','SimSun',serif", align: 'justify',
  },
  minimal: {
    label: '简洁黑白', accent: '#30343b', secondary: '#4b515a', muted: '#858b93',
    text: '#34383e', background: '#ffffff', quoteBackground: '#f4f5f6', border: '#e4e6e8',
    font: "'PingFang SC','Microsoft YaHei',sans-serif", align: 'left',
  },
} as const

export type WechatArticleTheme = keyof typeof WECHAT_ARTICLE_THEMES
