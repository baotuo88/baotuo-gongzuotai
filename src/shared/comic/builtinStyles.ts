import type { ComicStyleDefinition } from './types'

/**
 * 构建原创矢量画风示意卡片（SVG Data URI）。
 * 仅供卡片视觉辨识使用，明确标注「画风示意」而非模型实测生成图。
 */
function buildSwatchSvg(bg: string, primary: string, accent: string, ink: string, title: string, tag: string): string {
  const safeTitle = title.replace(/[<>&"]/g, '')
  const safeTag = tag.replace(/[<>&"]/g, '')
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 150">`,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg}"/><stop offset="100%" stop-color="${primary}"/></linearGradient></defs>`,
    `<rect width="240" height="150" rx="14" fill="url(#g)"/>`,
    `<circle cx="188" cy="36" r="34" fill="${accent}" opacity="0.32"/>`,
    `<circle cx="52" cy="118" r="44" fill="${accent}" opacity="0.22"/>`,
    `<rect x="18" y="20" width="68" height="22" rx="11" fill="${ink}" opacity="0.16"/>`,
    `<text x="52" y="35" text-anchor="middle" font-size="11" font-family="sans-serif" fill="${ink}">${safeTag}</text>`,
    `<g transform="translate(136 52)" stroke="${ink}" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round">`,
    `<circle cx="28" cy="24" r="18" fill="${bg}" opacity="0.9"/>`,
    `<circle cx="22" cy="22" r="2.2" fill="${ink}"/>`,
    `<circle cx="34" cy="22" r="2.2" fill="${ink}"/>`,
    `<path d="M23 30 Q28 35 33 30"/>`,
    `<path d="M12 58 C14 44 42 44 44 58" fill="${accent}" opacity="0.72"/>`,
    `</g>`,
    `<text x="20" y="102" font-size="20" font-weight="700" font-family="sans-serif" fill="${ink}">${safeTitle}</text>`,
    `<text x="20" y="126" font-size="11" font-family="sans-serif" fill="${ink}" opacity="0.75">画风示意卡</text>`,
    `</svg>`,
  ].join('')
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/**
 * P0 要求的 12 种内置手绘漫画风格。
 * 内置风格只读，不可直接覆盖；用户可复制为「我的风格」再编辑。
 */
export const BUILTIN_COMIC_STYLES: readonly ComicStyleDefinition[] = [
  {
    id: 'builtin-warm-pink-couple',
    schemaVersion: 1,
    name: '暖粉情侣',
    description: '温馨、可爱、治愈的 Q 版手绘情侣日常漫画，奶油底色与柔和圆润线条。',
    category: '情感日常',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#fff4f0', '#f7d5cf', '#e88b84', '#5b3029', '暖粉情侣', '默认推荐'),
    colors: '暖粉色、奶油白、浅棕色，低饱和度柔和过渡',
    lines: '柔和圆润的暖棕色手绘勾线，无生硬黑边',
    characterProportion: '2.5头身 Q 版可爱比例，表情生动细腻',
    forbidden: '杂乱背景、乱码文字、水印、恐怖写实比例',
    referenceImages: [],
    prompts: {
      positive: 'cute chibi couple comic illustration, warm pastel pink and cream background, soft rounded brown ink lines, cozy hand drawn storybook texture, expressive cute faces, clean minimalist background, space left for speech captions',
      negative: 'watermark, signature, blurry, distorted anatomy, extra limbs, garbled text, embedded letters, cluttered background, harsh dark shadows',
      character: '同一作品中保持人物发型、五官和服装配色一致',
      composition: '人物居中偏上或留出底部旁白区，背景简洁柔和',
      copywriting: '口语化、温暖治愈、有日常共鸣，适合小红书与公众号',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-bean-person',
    schemaVersion: 1,
    name: '小豆人',
    description: '圆滚滚豆豆眼极简角色，搞笑吐槽、职场摸鱼与反转梗图利器。',
    category: '搞笑吐槽',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#fef9e7', '#f5e1a4', '#e8a849', '#3a2c1a', '小豆人', '轻快搞笑'),
    colors: '米白底色、浅鹅黄、淡粉腮红、少量亮色点缀',
    lines: '均匀粗细的黑色马克笔圆润线条',
    characterProportion: '头大身小的豆状Q版身体，豆豆眼与夸张颜艺',
    forbidden: '写实五官、复杂光影、写实肌肉线条、画面内乱码',
    referenceImages: [],
    prompts: {
      positive: 'minimalist cute bean-shaped chibi characters, dot eyes, round blobby body, expressive funny reactions, clean cream paper background, bold smooth marker outlines, flat pastel shading, comedic webcomic panel style',
      negative: 'realistic face, detailed anatomy, 3d render, watermark, text, letters, blurry, dark gritty lighting',
      character: '用小饰品、发型轮廓或上衣颜色区分角色并全程保持一致',
      composition: '大幅留白突出表情包式动作与夸张反差',
      copywriting: '节奏明快、幽默接地气、带反转笑点',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-stick-figure',
    schemaVersion: 1,
    name: '简笔小人',
    description: '纸面手绘涂鸦感简笔画，适合干货拆解、思维表达和轻幽默故事。',
    category: '极简叙事',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#f7f5ef', '#e3dfd3', '#c89b6e', '#2d2926', '简笔小人', '极简清晰'),
    colors: '素描纸白、炭黑线条、少量橙黄/浅蓝荧光笔高亮',
    lines: '自然手绘钢笔/圆珠笔线条，略带纸面笔触',
    characterProportion: '简约圆头简笔小人，肢体动作利落有张力',
    forbidden: '厚涂写实、照片质感、大面积暗黑背景、乱码文字',
    referenceImages: [],
    prompts: {
      positive: 'charming hand-drawn stick figure comic illustration on off-white notebook paper, expressive ink pen doodles, selective warm yellow and coral highlighter accents, clear visual storytelling, uncluttered layout',
      negative: 'photorealistic, 3d cgi, complex oil painting, watermark, garbled text, dark muddy background',
      character: '用领带、眼镜、马尾或围巾等简单特征稳定区分角色',
      composition: '像手账插图一样清晰分区，留出字幕条与标注空间',
      copywriting: '一针见血、金句密集、适合收藏转发',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-japanese-manga',
    schemaVersion: 1,
    name: '日系漫画',
    description: '清透赛璐璐彩漫风格，分镜镜头感强，适合青春、恋爱与剧情向故事。',
    category: '剧情连载',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#edf4ff', '#c9ddfa', '#6f9ce6', '#1f2d47', '日系漫画', '剧情分镜'),
    colors: '清爽日系赛璐璐上色，通透日光感与细腻渐变',
    lines: '精致纤细的日漫勾线，眼神高光清晰',
    characterProportion: '精致日系动漫比例，注重神态与镜头景别变化',
    forbidden: '僵硬站桩、比例崩坏、画面内英文日文乱码、水印',
    referenceImages: [],
    prompts: {
      positive: 'clean Japanese anime manga color illustration, cel shading, crisp fine lineart, cinematic framing, expressive anime characters, soft sunlight atmosphere, slice-of-life manga quality, no speech text inside artwork',
      negative: 'western cartoon, 3d model, watermark, speech bubbles with text, garbled letters, deformed hands, extra fingers, lowres',
      character: '明确固定瞳色、发色、刘海与服装，跨镜头保持一致',
      composition: '交替使用近景表情、中景互动与全景环境交代',
      copywriting: '有画面感与情绪递进，像追更短篇漫画',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-healing-picturebook',
    schemaVersion: 1,
    name: '治愈绘本',
    description: '温暖柔和的水粉绘本笔触，光影柔润，适合情感疗愈、成长与睡前故事。',
    category: '治愈温暖',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#f9f2e7', '#e9cfa9', '#cf8f5b', '#4b3321', '治愈绘本', '温柔光影'),
    colors: '暖杏色、柔和松绿、夕阳橘金，空气感柔光',
    lines: '淡彩铅与柔边水粉融合，几乎无生硬黑线',
    characterProportion: '圆润童话绘本比例，充满温暖和善氛围',
    forbidden: '冷酷赛博霓虹、尖锐惊悚元素、画面乱码、水印',
    referenceImages: [],
    prompts: {
      positive: 'warm healing picture book illustration, soft gouache and textured paper grain, gentle golden hour lighting, comforting cozy atmosphere, endearing storybook characters, delicate brushwork, clean margin for narration',
      negative: 'harsh neon, cyberpunk, photorealistic, watermark, text, letters, creepy face, distorted anatomy',
      character: '人物衣着温暖柔软，配饰与配色在全篇保持一致',
      composition: '开阔温柔的场景构图，底部预留安静的旁白呼吸感',
      copywriting: '温柔克制、细腻抒情、有疗愈力量',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-kids-crayon',
    schemaVersion: 1,
    name: '儿童蜡笔',
    description: '童趣油画棒与蜡笔颗粒质感，色彩明快纯真，适合亲子日常与萌趣故事。',
    category: '亲子萌趣',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#fff8e6', '#ffd996', '#f07c63', '#4d2b1d', '儿童蜡笔', '童趣手绘'),
    colors: '明快暖黄、珊瑚红、天蓝、草绿，蜡笔肌理明显',
    lines: '粗颗粒油画棒手绘边线，自然涂色不拘谨',
    characterProportion: '圆脸大眼萌娃比例，童真质朴',
    forbidden: '成人化性感元素、写实照片风、暗黑压抑色调、文字乱码',
    referenceImages: [],
    prompts: {
      positive: 'playful children crayon and oil pastel illustration, grainy textured drawing paper, bright cheerful warm colors, innocent naive hand-drawn charm, cute round characters, joyful storybook art',
      negative: 'photorealistic, dark horror, glossy 3d, watermark, text, letters, blurry, distorted limbs',
      character: '用鲜明色块服装和可爱帽子/背包稳固角色识别度',
      composition: '构图单纯饱满，主体大而清晰',
      copywriting: '童真轻快、亲子可读、充满画面童趣',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-guofeng-handdrawn',
    schemaVersion: 1,
    name: '国风手绘',
    description: '宣纸淡彩与工笔线描结合，典雅暖棕朱砂配色，适合古风故事与文化科普。',
    category: '东方美学',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#f4ead9', '#dcb98a', '#b64a38', '#331d12', '国风手绘', '宣纸淡彩'),
    colors: '宣纸米黄、赭石棕、朱砂红、青黛绿，典雅沉静',
    lines: '流畅毛笔勾线与淡墨晕染，留白雅致',
    characterProportion: '优雅国风插画或古风 Q 版比例，服饰形制考究',
    forbidden: '现代塑料3D感、荧光霓虹色、错乱古装结构、画面乱码',
    referenceImages: [],
    prompts: {
      positive: 'Chinese guofeng hand-painted illustration, rice paper texture, delicate ink brushwork with warm mineral watercolor wash, ochre gold and vermilion accents, poetic traditional atmosphere, elegant composition with breathing room',
      negative: '3d render, neon cyberpunk, western comic, watermark, garbled calligraphy, blurry, deformed hands',
      character: '固定发髻、发饰、汉服衣领与主色调，保持全篇统一',
      composition: '讲究东方留白与层次远近，留出底部典雅题字区',
      copywriting: '温润雅致、深入浅出、富有东方韵味',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-american-retro',
    schemaVersion: 1,
    name: '美式复古',
    description: '复古波普网点与暖调印刷色，线条干脆有力，适合观点表达与爽感叙事。',
    category: '复古潮流',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#f7ecd5', '#e4b363', '#c84b31', '#1f1c18', '美式复古', '波普网点'),
    colors: '复古米黄纸底、砖红、芥末黄、普鲁士蓝、半调网点',
    lines: '粗黑墨水轮廓与利落阴影块',
    characterProportion: '夸张动感的美式复古漫画比例，动作张力足',
    forbidden: '日系萌妹柔光、模糊塑料感、画面乱码英文字母、水印',
    referenceImages: [],
    prompts: {
      positive: 'vintage American retro comic book illustration, bold black ink outlines, halftone dot texture, warm aged newsprint paper, brick red mustard yellow and teal palette, dynamic expressive poses, clean no-text artwork',
      negative: 'anime pastel, photorealistic, 3d cgi, speech bubbles with text, garbled English words, watermark, blurry',
      character: '轮廓鲜明、服饰标志性强，便于跨分镜一眼认出',
      composition: '戏剧化视角与强明暗对比，画面冲击力强',
      copywriting: '犀利直接、有态度、节奏紧凑',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-bw-manga',
    schemaVersion: 1,
    name: '黑白漫画',
    description: '经典黑白墨线与网点纸质感，纯粹故事张力，适合悬疑、职场与深度叙事。',
    category: '经典黑白',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#f3f2ee', '#d6d4ce', '#6b6a66', '#171717', '黑白漫画', '墨线网点'),
    colors: '纯黑白灰层次、细腻网点阴影，高对比度',
    lines: 'G 笔蘸水墨线，粗细变化富有表现力',
    characterProportion: '经典连载漫画比例，侧重眼神、光影和镜头切换',
    forbidden: '彩色渐变、油腻3D光、画面乱码文字、水印',
    referenceImages: [],
    prompts: {
      positive: 'classic black and white monochrome manga illustration, crisp G-pen ink lineart, screentone shading, dramatic contrast, expressive storytelling panel, clean margins without embedded text',
      negative: 'colorful, rainbow, 3d render, photorealistic, watermark, text, speech bubble letters, blurry',
      character: '通过发丝造型、黑白衣着反差和脸部特征保持一致',
      composition: '黑白留白平衡，善用特写与阴影烘托情绪',
      copywriting: '克制有力、沉浸感强、突出戏剧张力',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-colored-pencil-diary',
    schemaVersion: 1,
    name: '彩铅日记',
    description: '细腻彩铅叠色与手账纸纹，生活气十足，适合日常记录、旅行与美食心得。',
    category: '生活手账',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#fcf8ef', '#ebd8be', '#c97b63', '#473428', '彩铅日记', '手账质感'),
    colors: '柔和暖棕、豆沙粉、橄榄绿、奶油米黄，彩铅叠涂笔触',
    lines: '棕色细彩铅轮廓，温柔自然',
    characterProportion: '亲切生活化插画比例，道具与生活细节丰富',
    forbidden: '冰冷工业风、过度饱和荧光色、画面乱码、水印',
    referenceImages: [],
    prompts: {
      positive: 'delicate colored pencil diary illustration on cream sketchbook paper, soft hatched pencil strokes, cozy everyday life details, warm earthy pastel tones, charming hand-drawn journal aesthetic',
      negative: 'glossy 3d, neon colors, harsh digital airbrush, watermark, garbled text, blurry, deformed hands',
      character: '穿着日常舒适服装，发型与小配件在各页保持一致',
      composition: '温馨生活场景特写与小物件呼应，适合手账式阅读',
      copywriting: '真诚自然、像朋友写日记分享生活点滴',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-watercolor-comic',
    schemaVersion: 1,
    name: '水彩漫画',
    description: '清透淡彩水晕与钢笔淡彩结合，轻盈通透，适合情感散文与城市故事。',
    category: '文艺清新',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#f0f7f6', '#c5dfd9', '#e59a7c', '#263d3a', '水彩漫画', '清透水晕'),
    colors: '透明水彩浅青、暖桃、淡赭、柔和留白水痕',
    lines: '细钢笔手绘线搭配自然水彩晕染',
    characterProportion: '轻盈文艺插画比例，情绪含蓄自然',
    forbidden: '厚重油漆质感、暗黑重金属风、画面乱码、水印',
    referenceImages: [],
    prompts: {
      positive: 'transparent watercolor comic illustration, delicate ink line and wash, soft wet-on-wet pigment blooms on cold-press watercolor paper, airy light, gentle poetic atmosphere, no text in image',
      negative: 'heavy 3d render, harsh black shadows, neon, watermark, garbled text, blurry, distorted faces',
      character: '人物服装采用清透主色调，跨页维持轮廓与配色一致',
      composition: '柔和留白与光影呼吸感，留出下方清爽字幕区',
      copywriting: '细腻走心、有文艺质感但不矫情',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
  {
    id: 'builtin-science-handdrawn',
    schemaVersion: 1,
    name: '科普手绘',
    description: '清晰明快的信息图解手绘风，步骤明了，适合知识科普、教程与逻辑拆解。',
    category: '知识科普',
    isBuiltin: true,
    previewSvg: buildSwatchSvg('#f4f6ee', '#d5e0c4', '#4e7c6a', '#233329', '科普手绘', '图解干货'),
    colors: '浅暖白底、鼠尾草绿、暖琥珀黄、深墨绿重点色',
    lines: '清晰干净的手绘针管笔线条，结构一目了然',
    characterProportion: '亲切可爱的讲解角色配直观示意道具/箭头图标',
    forbidden: '花哨喧宾夺主背景、错误科学示意、画面内生成中文乱码、水印',
    referenceImages: [],
    prompts: {
      positive: 'clear educational hand-drawn explainer comic illustration, clean fineliner ink lines, warm off-white background, sage green and amber accent colors, friendly mascot guide with clear visual metaphors and diagrams, zero embedded text or letters',
      negative: 'garbled text, unreadable labels, cluttered chaotic background, dark moody lighting, watermark, photorealistic',
      character: '固定一名亲切讲解员形象贯穿全部页面',
      composition: '每页只讲清一个核心概念，图形直观、下方预留准确中文说明区',
      copywriting: '条理清晰、通俗易懂、忠实事实不夸大',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  },
]

export function getBuiltinStyleById(id: string): ComicStyleDefinition | undefined {
  return BUILTIN_COMIC_STYLES.find((style) => style.id === id)
}

export const DEFAULT_COMIC_STYLE_ID = BUILTIN_COMIC_STYLES[0].id

export const BLANK_STYLE_TEMPLATE_MD = `# 我的漫画风格

> 仅填写想指定的项目即可，其他项留空由系统使用默认值或 AI 补全。可复制本模板到自定义风格输入框，也可保存为 MD/TXT 后导入。

## 风格名称

## 风格描述

## 色彩要求

## 人物要求

## 画面要求

## 正向提示词（可选）

## 负向提示词（可选）

## 禁止出现

## 默认图片数量
6

## 默认图片比例
3:4

## 文案风格

## 参考图（可选）
`

export const FILLED_STYLE_TEMPLATE_MD = `# 我的漫画风格

> 仅填写想指定的项目即可，其他项留空由系统使用默认值或 AI 补全。可复制本模板到自定义风格输入框，也可保存为 MD/TXT 后导入。

## 风格名称
暖粉手绘情侣漫画

## 风格描述
温馨、可爱、治愈的 Q 版手绘漫画，线条柔和圆润。

## 色彩要求
暖粉色、奶油白、浅棕色，低饱和度。

## 人物要求
Q 版人物，五官可爱，同一作品内尽量保持发型、外貌、衣服一致。具体人物由故事与角色设置决定。

## 画面要求
背景简洁、重点突出人物和剧情，留出中文对白区域。

## 正向提示词（可选）
cute chibi, hand drawn illustration, warm pastel pink, cream background, soft rounded lines, clean composition

## 负向提示词（可选）
watermark, blurry, distorted anatomy, garbled text, busy background

## 禁止出现
复杂背景、乱码、水印、畸形人物。

## 默认图片数量
6

## 默认图片比例
3:4

## 文案风格
口语化、自然、有情绪价值，适合小红书和公众号。

## 参考图（可选）
在工作台自定义风格中上传参考图，或将获得授权的参考图放入 ZIP 风格包并在 style.json 中声明相对路径。
`

export const FILLED_STYLE_TEMPLATE_JSON = JSON.stringify(
  {
    schemaVersion: 1,
    name: '暖粉手绘情侣漫画',
    description: '温馨、可爱、治愈的Q版手绘漫画',
    category: '情感漫画',
    referenceImages: [],
    prompts: {
      positive: 'cute chibi, warm pastel pink, cream background, hand drawn illustration, soft rounded lines',
      negative: 'watermark, blurry, distorted anatomy, garbled text',
      character: '同一作品中保持人物外貌和服装一致',
      composition: '背景简洁，突出人物，预留对白区域',
      copywriting: '口语化、自然、有情绪价值',
    },
    defaults: {
      pageCount: 6,
      aspectRatio: '3:4',
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
    },
  },
  null,
  2,
)
