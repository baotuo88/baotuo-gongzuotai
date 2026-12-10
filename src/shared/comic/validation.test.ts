import { describe, expect, it } from 'vitest'
import { BUILTIN_COMIC_STYLES } from './builtinStyles'
import {
  buildStoryDiffusionAnchorPlan,
  evaluateBackendCapabilities,
  parseSafeClipboardHtml,
  resolveAutoPageCount,
  validateComicEnqueueRequest,
  validateStoryboard,
  wrapChineseText,
} from './validation'

describe('Comic Studio shared validation & presets', () => {
  it('ships at least 12 distinct built-in comic styles with valid prompts and defaults', () => {
    expect(BUILTIN_COMIC_STYLES.length).toBeGreaterThanOrEqual(12)
    const ids = new Set(BUILTIN_COMIC_STYLES.map((s) => s.id))
    const names = new Set(BUILTIN_COMIC_STYLES.map((s) => s.name))
    expect(ids.size).toBe(BUILTIN_COMIC_STYLES.length)
    expect(names.size).toBe(BUILTIN_COMIC_STYLES.length)
    for (const style of BUILTIN_COMIC_STYLES) {
      expect(style.isBuiltin).toBe(true)
      expect(style.prompts.positive.length).toBeGreaterThan(20)
      expect(style.prompts.negative.length).toBeGreaterThan(10)
      expect(style.previewSvg?.startsWith('data:image/svg+xml')).toBe(true)
    }
  })

  it('parses mixed clipboard HTML in reading order, strips XSS/scripts, and flags remote URLs without fetching', () => {
    const html = `
      <div>
        <script>alert("xss")</script>
        <iframe src="https://evil.example/a"></iframe>
        <p>第一段文字<br>保留换行</p>
        <img src="data:image/png;base64,iVBORw0KGgo=" alt="图一" onerror="alert(1)" />
        <img src="javascript:alert(2)" />
        <img src="https://cdn.example.com/remote.png" alt="远程图" />
        <p>第二段文字</p>
      </div>
    `
    const fragments = parseSafeClipboardHtml(html)
    expect(fragments).toEqual([
      { type: 'text', value: '第一段文字\n保留换行' },
      { type: 'image-data', value: 'data:image/png;base64,iVBORw0KGgo=', alt: '图一' },
      { type: 'remote-image-url', value: 'https://cdn.example.com/remote.png', alt: '远程图' },
      { type: 'text', value: '第二段文字' },
    ])
  })

  it('allows pure text, pure image (with vision or manual notes), and mixed inputs while blocking unconfigured/unsupported combos', () => {
    const onlineCaps = evaluateBackendCapabilities({
      engine: 'online',
      hasTextBackend: true,
      hasVisionBackend: true,
      imageBackend: { kind: 'llm-image', llm: { baseUrl: 'https://api.example.com/v1', model: 'gpt-image-1' } },
    })

    // 纯图片在具备视觉能力时可直接提交
    const pureImageOk = validateComicEnqueueRequest(
      {
        sourceBlocks: [{ id: 'i1', type: 'image', order: 0, assetId: 'asset-1', purpose: 'content' }],
        style: { mode: 'builtin' },
        pageCount: 4,
        aspectRatio: '3:4',
        engine: 'online',
      },
      onlineCaps,
    )
    expect(pureImageOk.ok).toBe(true)

    // 纯图片且缺少视觉能力、无手动说明时给出明确 VISION_UNSUPPORTED
    const noVisionCaps = { ...onlineCaps, vision: false }
    const pureImageBlocked = validateComicEnqueueRequest(
      {
        sourceBlocks: [{ id: 'i1', type: 'image', order: 0, assetId: 'asset-1', purpose: 'content' }],
        style: { mode: 'builtin' },
        pageCount: 4,
        engine: 'online',
      },
      noVisionCaps,
    )
    expect(pureImageBlocked.ok).toBe(false)
    if (!pureImageBlocked.ok) expect(pureImageBlocked.issue.code).toBe('VISION_UNSUPPORTED')

    // 补充手动图片说明后放行
    const pureImageManual = validateComicEnqueueRequest(
      {
        sourceBlocks: [{ id: 'i1', type: 'image', order: 0, assetId: 'asset-1', purpose: 'content' }],
        style: { mode: 'builtin' },
        pageCount: 4,
        manualImageNotes: '一张猫咪在阳台晒太阳的照片',
        engine: 'online',
      },
      noVisionCaps,
    )
    expect(pureImageManual.ok).toBe(true)

    // StoryDiffusion 单张任务直接拒绝，绝不静默切换引擎
    const sdCaps = evaluateBackendCapabilities({
      engine: 'storydiffusion',
      hasTextBackend: true,
      hasVisionBackend: false,
      storyDiffusionReady: true,
    })
    const sdSingle = validateComicEnqueueRequest(
      {
        sourceBlocks: [{ id: 't1', type: 'text', order: 0, text: '一个小故事' }],
        style: { mode: 'builtin' },
        pageCount: 1,
        engine: 'storydiffusion',
      },
      sdCaps,
    )
    expect(sdSingle.ok).toBe(false)
    if (!sdSingle.ok) expect(sdSingle.issue.code).toBe('ENGINE_UNSUPPORTED')
  })

  it('validates storyboard page count, unique indices, and character references strictly', () => {
    const valid = validateStoryboard(
      {
        title: '测试漫画',
        description: '测试发布文案',
        tags: ['#日常', '手绘'],
        characters: [{ id: 'female', name: '女孩', description: '棕色卷发', referenceAssetIds: [] }],
        pages: [
          {
            index: 1,
            scene: '回家',
            caption: '下班了。',
            dialogues: [{ speakerId: 'female', text: '好累呀！' }],
            imagePrompt: 'chibi girl walking home',
            negativePrompt: 'watermark',
            characterIds: ['female'],
          },
          {
            index: 2,
            scene: '惊喜',
            caption: '桌上摆着蛋糕。',
            dialogues: [],
            imagePrompt: 'birthday cake on table',
            negativePrompt: 'watermark',
            characterIds: ['female'],
          },
        ],
      },
      2,
    )
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.storyboard.tags).toEqual(['日常', '手绘'])
    }

    const badRef = validateStoryboard(
      {
        title: '错误引用',
        description: '',
        tags: [],
        characters: [{ id: 'female', name: '女孩', description: '棕色卷发', referenceAssetIds: [] }],
        pages: [
          {
            index: 1,
            scene: '场景',
            caption: '旁白',
            dialogues: [{ speakerId: 'ghost', text: '谁在说话' }],
            imagePrompt: 'scene',
            negativePrompt: '',
            characterIds: ['unknown_char'],
          },
        ],
      },
      2,
    )
    expect(badRef.ok).toBe(false)
    if (!badRef.ok) {
      expect(badRef.errors.some((e) => e.includes('分镜张数不符'))).toBe(true)
      expect(badRef.errors.some((e) => e.includes('unknown_char'))).toBe(true)
      expect(badRef.errors.some((e) => e.includes('ghost'))).toBe(true)
    }
  })

  it('builds StoryDiffusion hidden anchors, strips them from user count, and enforces character/PhotoMaker limits', () => {
    const chars = [
      { id: 'female', name: '女孩', description: 'brown hair, pink cardigan', referenceAssetIds: [] },
      { id: 'male', name: '男孩', description: 'black hair, cream hoodie', referenceAssetIds: [] },
    ]
    const pages = [1, 2, 3, 4].map((index) => ({
      index,
      scene: `场景 ${index}`,
      caption: `第 ${index} 幕`,
      dialogues: [],
      imagePrompt: `scene ${index}`,
      negativePrompt: '',
      characterIds: index === 3 ? ['female', 'male'] : ['female'],
    }))

    // text-only 正常构建 2 个隐藏锚点 + 4 个用户分镜
    const textPlan = buildStoryDiffusionAnchorPlan(chars, pages, 'text-only')
    expect(textPlan.ok).toBe(true)
    if (textPlan.ok) {
      expect(textPlan.plan.anchorCount).toBe(2)
      expect(textPlan.plan.allPrompts).toHaveLength(6)
      expect(textPlan.plan.outputPanelIndices).toEqual([2, 3, 4, 5])
      expect(textPlan.plan.panelPrompts[2]).toContain('(female) and (male)')
    }

    // PhotoMaker 模式拒绝双角色同框
    const pmBlocked = buildStoryDiffusionAnchorPlan(chars, pages, 'photomaker')
    expect(pmBlocked.ok).toBe(false)
    if (!pmBlocked.ok) expect(pmBlocked.issue.code).toBe('ENGINE_UNSUPPORTED')

    // 超过 2 名角色拒绝
    const threeChars = [...chars, { id: 'cat', name: '小猫', description: 'orange cat', referenceAssetIds: [] }]
    const tooMany = buildStoryDiffusionAnchorPlan(threeChars, pages, 'text-only')
    expect(tooMany.ok).toBe(false)
  })

  it('wraps Chinese captions cleanly while obeying punctuation rules', () => {
    const lines = wrapChineseText('原来被惦记，就是生活里最温柔的小幸福！明天也要开心。', 8, 4)
    expect(lines.length).toBeGreaterThanOrEqual(2)
    for (const line of lines) {
      expect(/^[，。！？、；：》」』）】]/.test(line)).toBe(false)
      expect(/[《「『（【]$/.test(line)).toBe(false)
    }
    expect(resolveAutoPageCount([{ id: 't1', type: 'text', order: 0, text: '短短一句话' }])).toBe(4)
  })
})
