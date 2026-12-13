/**
 * 公众号图文创作工作台（多页分镜）。
 *
 * 流程：粘贴素材 → 文本模型拆页（事实提取 + 分镜）→ 分镜页卡 → 逐页生成
 * 带文字的竖图（图片模型直接把标题/副标题渲染进图）。
 *
 * 复用现有能力：generateStoryboard（文本拆页）、generateImages（生底图）、
 * listBackends（文字/图片后端）、风格预设（stylePresets 里「奶油粉」等）。
 */

import { ArrowLeft, Sparkle, ImageSquare, TrashSimple, ArrowSquareOut, DownloadSimple, X, Lightbulb, PaperPlaneTilt } from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  generateStoryboard,
  generateGraphicArticleStage,
  compareGraphicArticleStyles,
  exportGraphicArticlePackage,
  listGraphicArticleStylePresets,
  saveGraphicArticleStylePreset,
  deleteGraphicArticleStylePreset,
  createCreation,
  enqueueImages,
  listBackends,
  assetUrl,
  exportGraphicZip,
  getGraphicSession,
  saveGraphicSession,
  listTasks,
  waitForTask,
  suggestInspirations,
  type Backend,
  type ArticleWorkflowState,
  type GraphicSession,
  type StoryboardResult,
  type StoryboardPage,
} from '../hostClient'
import { absoluteAssetUrl } from '../Lightbox'
import { GroupedModelPicker, backendToGroup, decodePick, type ModelGroup } from '../GroupedModelPicker'
import { buildPageTaskMap, extractAssetId } from './graphicRecover'
import { extractImageFilesFromClipboard, readImageAsDataUrl } from '../pasteImages'
import { GraphicPublishModal } from './GraphicPublishModal'
import { ArticleDraftModal } from './ArticleDraftModal'
import { ArticleSourcesEditor, ArticleParagraphChecks } from './ArticleEvidenceEditor'
import { articleWithSourceReferences, getArticleParagraphReviews } from '../../../shared/articleEvidence'
import { ARTICLE_ARCHETYPES, ARTICLE_DRAFT_LIMIT, ARTICLE_LENGTHS, ARTICLE_STYLES, ARTICLE_STYLE_PRESET_LIMIT, ARTICLE_VERSION_LIMIT, ARTICLE_WORKFLOW_STAGES, confirmArticleStage, deleteArticleVersion, editArticleStage, emptyArticleWorkflow, inspectArticle, invalidateArticleWorkflow, restoreArticleVersion, saveArticleVersion, type ArticleArchetype, type ArticleLength, type ArticleStylePreset } from '../../../shared/articleWorkflow'

interface Toast {
  (message: string, tone?: 'info' | 'success' | 'warning'): void
}

/** 固定 IP 角色 prompt（对应 PROMPTS.md Prompt 3）。 */
const CHARACTER_PROMPT = [
  'Recurring character reference: an ADULT youthful chibi woman with long, voluminous wavy chestnut-brown hair, a medium pink satin bow near her temple, large shining warm-brown eyes, soft rosy cheeks, delicate gold rectangular drop earrings, a small heart necklace, a pink dress or top with an oversized cozy cream cardigan.',
  'Cute round facial proportions and expressive eyebrows. Soft watercolor-pencil linework, warm cream and blush palette, gentle texture, refined small details and balanced highlights.',
  'This is the EXACT SAME recurring mascot across all images. Preserve recognizable face structure, eye color, hair length and chestnut color, pink hair bow, earrings and outfit palette. Vary only expression, hand pose, props and composition to match the page story.',
].join(' ')

/** 固定画风 prompt（对应 PROMPTS.md Prompt 4）。 */
const STYLE_PROMPT = [
  'Brand visual style: high-quality pastel XiaoHongShu editorial chibi illustration.',
  'Cream-white background, soft blush-pink paper textures, chestnut-brown pencil outlines, tiny gold starbursts, minimal heart doodles, gentle peach highlights, cozy hand-drawn scrapbook aesthetic.',
  'Sweet and warm, polished and readable, clean negative space, confident visual hierarchy, consistent color palette across the series. Cute but not childish.',
  'No watermarks, no unrelated text, no logos. Avoid photorealism, neon gradients, heavily saturated harsh colors, cluttered backgrounds.',
  'Primary palette: #FFF6F1 (cream), #F6A4B5 (pink), #7A4D39 (chestnut), #F4C46E (soft gold), #F3DDCE (warm beige).',
].join(' ')

/** 图片模型直接在图中渲染标题/副标题文字（对应 Prompt 5 的 on-image text 约束）。 */
function buildPagePrompt(page: StoryboardPage, total: number): string {
  const textLines: string[] = []
  if (page.title) textLines.push(`Main headline (exact text): ${page.title}`)
  if (page.subtitle) textLines.push(`Subheading (exact text): ${page.subtitle}`)
  const textBlock = textLines.length
    ? [
        'ON-IMAGE TEXT — render the following text EXACTLY, in clean Simplified Chinese, directly inside the illustration:',
        ...textLines,
        'Typography: legible hand-lettered style matching the scrapbook aesthetic; centered or well-placed in reserved negative space; no typos, no missing strokes, no cut-off or overlapping characters; keep the character face unobstructed.',
      ].join('\n')
    : 'No on-image text required for this page.'
  return [
    `Create exactly ONE standalone, full-resolution vertical illustration for a social post page. Never compose a multi-page collage, 2x2, 4-panel, grid, or contact sheet.`,
    `Page ${page.page_no} of ${total}.`,
    `Page purpose: ${page.page_type}.`,
    `Narrative subject: ${page.visual_brief || page.title}.`,
    `Main character: ${CHARACTER_PROMPT}.`,
    `Visual style: ${STYLE_PROMPT}.`,
    `Canvas aspect ratio: 4:5.`,
    textBlock,
  ].join('\n')
}

/** 为一批后端生成默认选中值（第一个后端 + 其默认模型）。 */
function pickDefault(backends: Backend[]): string {
  const first = backends[0]
  if (!first) return ''
  const group = backendToGroup(first)
  const model = group.models[0] ?? ''
  return model ? `${group.id}::${model}` : ''
}

interface PageRecord {
  page: StoryboardPage
  /** 该页底图 asset id（生图成功后填充）。 */
  assetId?: string
  busy?: boolean
  error?: string
}

export function GraphicStudioPage({ onBack, onToast, onOpenSettings }: { onBack: () => void; onToast: Toast; onOpenSettings?: () => void }) {
  const [sourceText, setSourceText] = useState('')
  const [topic, setTopic] = useState('')
  const [pageCount, setPageCount] = useState(4)
  const [textBackends, setTextBackends] = useState<Backend[]>([])
  const [textPick, setTextPick] = useState('')
  const [imageBackends, setImageBackends] = useState<Backend[]>([])
  const [imagePick, setImagePick] = useState('')
  const [breaking, setBreaking] = useState(false)
  const [articleWorkflow, setArticleWorkflow] = useState<ArticleWorkflowState>(emptyArticleWorkflow)
  const [articleVersionName, setArticleVersionName] = useState('')
  const [articleCompareIds, setArticleCompareIds] = useState({ left: '', right: '' })
  const [articleStylePresets, setArticleStylePresets] = useState<ArticleStylePreset[]>([])
  const [selectedArticleStylePresetId, setSelectedArticleStylePresetId] = useState('')
  const [articleStylePresetName, setArticleStylePresetName] = useState('')
  const [articleStylePresetError, setArticleStylePresetError] = useState('')
  const [articleStylePresetBusy, setArticleStylePresetBusy] = useState(false)
  const [articleGenerating, setArticleGenerating] = useState(false)
  const [articleStyleComparison, setArticleStyleComparison] = useState<{ signature: string; variants: Array<{ style: keyof typeof ARTICLE_STYLES; text: string; error: string }> } | null>(null)
  const [articlePackageExporting, setArticlePackageExporting] = useState(false)
  const [articleSaveMessage, setArticleSaveMessage] = useState('')
  const [articleSaveState, setArticleSaveState] = useState<'saved' | 'saving' | 'failed'>('saved')
  const articleAbortRef = useRef<AbortController | null>(null)
  const articleRevisionRef = useRef(0)
  const [storyboard, setStoryboard] = useState<StoryboardResult | null>(null)
  const [pages, setPages] = useState<PageRecord[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [warnings, setWarnings] = useState<string[]>([])
  const [suggestions, setSuggestions] = useState<Awaited<ReturnType<typeof suggestInspirations>>>([])
  const [suggesting, setSuggesting] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [publishingArticle, setPublishingArticle] = useState(false)
  const [referenceImages, setReferenceImages] = useState<string[]>([])
  const [sessionId, setSessionId] = useState('')
  const [restoredFlag, setRestoredFlag] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const pagesRef = useRef<PageRecord[]>(pages)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const restoredTextPickRef = useRef('')
  const restoredImagePickRef = useRef('')
  const pendingSaveRef = useRef<Promise<void>>(Promise.resolve())
  const sessionUpdatedAtRef = useRef<string | null>(null)
  const saveRevisionRef = useRef(0)
  const persistSession = useCallback((session: GraphicSession) => {
    const queued = pendingSaveRef.current.catch(() => {}).then(async () => {
      const updatedAt = await saveGraphicSession(session, sessionUpdatedAtRef.current)
      if (updatedAt) sessionUpdatedAtRef.current = updatedAt
    })
    pendingSaveRef.current = queued
    return queued
  }, [])

  useEffect(() => {
    let cancelled = false
    listBackends().then((list) => {
      if (cancelled) return
      const text = list.filter((b) => b.kind === 'llm-text')
      const image = list.filter((b) => b.kind === 'llm-image' || b.kind === 'comfyui')
      setTextBackends(text)
      setImageBackends(image)
    }).catch(() => {
      if (!cancelled) {
        setTextBackends([])
        setImageBackends([])
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    listGraphicArticleStylePresets().then((presets) => {
      if (!cancelled) {
        setArticleStylePresets(presets)
        setArticleStylePresetError('')
      }
    }).catch((cause) => {
      if (!cancelled) setArticleStylePresetError(cause instanceof Error ? cause.message : '风格预设加载失败')
    })
    return () => { cancelled = true }
  }, [])

  // 统一合并「恢复的 pick」与「已加载的后端列表」，消除两个异步操作（加载后端 /
  // 恢复会话）完成顺序不定带来的竞态：无论谁先完成，最终 pick 都是「恢复值（若
  // 其后端仍存在）否则回退到第一个后端」，且用户之后手动改选不会被覆盖。
  useEffect(() => {
    setTextPick((prev) => {
      const desired = restoredFlag ? restoredTextPickRef.current : prev
      return textBackends.some((b) => b.id === decodePick(desired)?.groupId) ? desired : pickDefault(textBackends)
    })
    setImagePick((prev) => {
      const desired = restoredFlag ? restoredImagePickRef.current : prev
      return imageBackends.some((b) => b.id === decodePick(desired)?.groupId) ? desired : pickDefault(imageBackends)
    })
  }, [textBackends, imageBackends, restoredFlag])

  // 状态变化时自动保存到后端会话（防抖，剥离 busy 瞬态，恢复完成前不写）。
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (!loaded) return
    const saveRevision = ++saveRevisionRef.current
    setArticleSaveState('saving')
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      setArticleSaveState('saving')
      persistSession({
        sourceText,
        topic,
        pageCount,
        textPick,
        imagePick,
        storyboard,
        pages: pages.map((p) => ({ page: p.page, assetId: p.assetId, error: p.error })),
        sessionId,
        articleWorkflow,
      }).then(() => {
        if (saveRevision === saveRevisionRef.current) { setArticleSaveState('saved'); setArticleSaveMessage('') }
      }).catch(() => {
        if (saveRevision === saveRevisionRef.current) {
          setArticleSaveState('failed')
          setArticleSaveMessage('草稿可能已在另一个标签页更新。请刷新后再继续，避免覆盖较新的内容。')
        }
      })
    }, 300)
    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
    }
  }, [loaded, sourceText, topic, pageCount, textPick, imagePick, storyboard, pages, sessionId, articleWorkflow, persistSession])

  useEffect(() => () => articleAbortRef.current?.abort(), [])

  // pagesRef 始终指向最新 pages，供异步回填逻辑读取。
  useEffect(() => {
    pagesRef.current = pages
  }, [pages])

  /** 用后端任务结果回填各页（success→assetId / failed→error / running→busy），返回是否仍有 running。 */
  const refreshFromTasks = useCallback(async (sid: string): Promise<boolean> => {
    try {
      const tasks = await listTasks({ kind: 'image' })
      const byPage = buildPageTaskMap(tasks, sid)
      if (!byPage.size) return false
      let hasRunning = false
      const next = pagesRef.current.map((p, i) => {
        const task = byPage.get(i)
        if (!task || p.assetId) return p
        if (task.status === 'success') {
          const id = extractAssetId(task)
          if (id) return { ...p, busy: false, assetId: id, error: undefined }
          return p
        }
        if (task.status === 'failed') return { ...p, busy: false, error: task.errorMessage ?? '生成失败' }
        if (task.status === 'running') {
          hasRunning = true
          return { ...p, busy: true, error: undefined }
        }
        return p
      })
      setPages(next)
      return hasRunning
    } catch {
      return false
    }
  }, [])

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [])

  /** 轮询后台进行中的生图任务，直到全部结束再回填结果。 */
  const startPolling = useCallback((sid: string) => {
    if (pollRef.current) return
    const tick = async () => {
      const running = await refreshFromTasks(sid)
      if (!running) stopPolling()
    }
    pollRef.current = setInterval(tick, 3000)
    void tick()
  }, [refreshFromTasks, stopPolling])

  // 卸载时清理轮询定时器。
  useEffect(() => stopPolling, [stopPolling])

  // 挂载时从后端恢复会话，并回填后台进行中/已完成的生图结果。
  useEffect(() => {
    let cancelled = false
    getGraphicSession()
      .then(async (session) => {
        if (cancelled) return
        setLoaded(true)
        if (!session) return
        setSourceText(session.sourceText)
        setTopic(session.topic)
        setPageCount(session.pageCount)
        restoredTextPickRef.current = session.textPick
        restoredImagePickRef.current = session.imagePick
        setRestoredFlag(true)
        setStoryboard(session.storyboard)
        setPages(session.pages.map((p) => ({ page: p.page, assetId: p.assetId, error: p.error })))
        setWarnings(session.storyboard?.warnings ?? [])
        setSessionId(session.sessionId)
        sessionUpdatedAtRef.current = session.updatedAt ?? null
        setArticleWorkflow(session.articleWorkflow)
        if (session.sessionId && session.pages.some((p) => !p.assetId)) {
          const stillRunning = await refreshFromTasks(session.sessionId)
          if (stillRunning && !cancelled) startPolling(session.sessionId)
        }
      })
      .catch(() => {
        if (!cancelled) setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [refreshFromTasks, startPolling])

  const textGroups = useMemo<ModelGroup[]>(() => textBackends.map(backendToGroup), [textBackends])
  const imageGroups = useMemo<ModelGroup[]>(() => imageBackends.map(backendToGroup), [imageBackends])

  // 由选中值解析出当前后端与模型。
  const textPickDecoded = decodePick(textPick)
  const imagePickDecoded = decodePick(imagePick)
  const textBackend = textBackends.find((b) => b.id === textPickDecoded?.groupId)
  const imageBackend = imageBackends.find((b) => b.id === imagePickDecoded?.groupId)
  const textModelId = textPickDecoded?.model ?? ''
  const imageModelId = imagePickDecoded?.model ?? ''

  const handlePasteReference = async (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = extractImageFilesFromClipboard(event.clipboardData)
    if (files.length === 0) return
    const hasText = Array.from(event.clipboardData?.items ?? []).some((item) => item.kind === 'string')
    if (!hasText) event.preventDefault()
    for (const file of files) {
      try {
        const dataUrl = await readImageAsDataUrl(file)
        setReferenceImages((prev) => [...prev, dataUrl])
      } catch (cause) {
        onToast(cause instanceof Error ? cause.message : '图片读取失败', 'warning')
      }
    }
  }

  const removeReference = (index: number) => {
    setReferenceImages((prev) => prev.filter((_, i) => i !== index))
  }

  const handleBreakdown = async () => {
    if (!sourceText.trim()) {
      onToast('请先粘贴素材文本', 'warning')
      return
    }
    setBreaking(true)
    stopPolling()
    setStoryboard(null)
    setPages([])
    setWarnings([])
    try {
      const result = await generateStoryboard({
        sourceText,
        topic,
        pageCount,
        platform: '公众号',
        backendId: textBackend?.id,
        provider: textBackend?.text?.provider,
        model: textModelId || textBackend?.text?.model,
      })
      setSessionId(crypto.randomUUID())
      setStoryboard(result)
      setPages(result.pages.map((p) => ({ page: p })))
      setWarnings(result.warnings ?? [])
      setActiveIndex(0)
      if (result.pages.length) onToast(`已拆成 ${result.pages.length} 页分镜`, 'success')
      else onToast('未拆出有效分镜，请调整素材或页数后重试', 'warning')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '拆页失败', 'warning')
    } finally {
      setBreaking(false)
    }
  }

  const generateArticleStage = async () => {
    if (!loaded || articleGenerating) return
    if (!sourceText.trim() || !topic.trim()) { onToast('请填写主题并提供素材，再开始长文工作流', 'warning'); return }
    if (!textBackend?.id) { onToast('请先选择文字模型', 'warning'); return }
    setArticleGenerating(true)
    const controller = new AbortController()
    articleAbortRef.current = controller
    const revision = articleRevisionRef.current
    try {
      const stage = articleWorkflow.stage
      if (saveTimer.current) clearTimeout(saveTimer.current)
      await persistSession({
        sourceText, topic, pageCount, textPick, imagePick, storyboard,
        pages: pages.map((page) => ({ page: page.page, assetId: page.assetId, error: page.error })),
        sessionId, articleWorkflow,
      })
      const text = await generateGraphicArticleStage({
        stage, topic, sourceText,
        previousDrafts: articleWorkflow.drafts.slice(0, stage),
        backendId: textBackend.id,
        model: textModelId || textBackend.text?.model,
        style: articleWorkflow.style,
        styleInstruction: articleWorkflow.styleInstruction,
        length: articleWorkflow.length,
        archetype: articleWorkflow.archetype,
      }, controller.signal)
      if (controller.signal.aborted || revision !== articleRevisionRef.current) return
      setArticleWorkflow((current) => editArticleStage(current, stage, text))
      onToast(`${ARTICLE_WORKFLOW_STAGES[stage]}已生成，请核对并编辑`, 'success')
    } catch (cause) {
      onToast(controller.signal.aborted ? '已取消本阶段生成' : cause instanceof Error ? cause.message : '阶段生成失败', controller.signal.aborted ? 'info' : 'warning')
    }
    finally { if (articleAbortRef.current === controller) articleAbortRef.current = null; setArticleGenerating(false) }
  }

  const compareArticleStyles = async () => {
    if (!loaded || articleGenerating || articleWorkflow.stage !== 7) return
    if (!articleWorkflow.approved.slice(0, 7).every(Boolean)) { onToast('请先确认选题至正文初稿的前七个阶段', 'warning'); return }
    if (!sourceText.trim() || !topic.trim() || !textBackend?.id) { onToast('请检查主题、真实素材和文字模型配置', 'warning'); return }
    setArticleGenerating(true)
    const controller = new AbortController()
    articleAbortRef.current = controller
    const revision = articleRevisionRef.current
    const signature = JSON.stringify({ topic, sourceText, drafts: articleWorkflow.drafts.slice(0, 7), style: articleWorkflow.style, styleInstruction: articleWorkflow.styleInstruction, length: articleWorkflow.length, archetype: articleWorkflow.archetype, sources: articleWorkflow.sources })
    try {
      if (saveTimer.current) clearTimeout(saveTimer.current)
      await persistSession({ sourceText, topic, pageCount, textPick, imagePick, storyboard, pages: pages.map((page) => ({ page: page.page, assetId: page.assetId, error: page.error })), sessionId, articleWorkflow })
      const variants = await compareGraphicArticleStyles({
        stage: 7, topic, sourceText, previousDrafts: articleWorkflow.drafts.slice(0, 7), backendId: textBackend.id,
        model: textModelId || textBackend.text?.model, style: articleWorkflow.style,
        styleInstruction: articleWorkflow.styleInstruction, length: articleWorkflow.length,
        archetype: articleWorkflow.archetype, styles: ['clear', 'warm', 'lively'],
      }, controller.signal)
      if (controller.signal.aborted || revision !== articleRevisionRef.current) return
      setArticleStyleComparison({ signature, variants })
      onToast('三种风格草稿已生成；请选择后人工编辑、核验并重新确认', 'success')
    } catch (cause) {
      onToast(controller.signal.aborted ? '已取消多风格对照' : cause instanceof Error ? cause.message : '风格对照失败', controller.signal.aborted ? 'info' : 'warning')
    } finally {
      if (articleAbortRef.current === controller) articleAbortRef.current = null
      setArticleGenerating(false)
    }
  }

  const useArticleStyleVariant = (variant: { style: keyof typeof ARTICLE_STYLES; text: string }) => {
    if (!variant.text || !window.confirm(`将「${ARTICLE_STYLES[variant.style].label}」草稿替换当前润色稿。替换后需重新编辑、核验并确认，是否继续？`)) return
    articleRevisionRef.current += 1
    articleAbortRef.current?.abort()
    setArticleWorkflow((current) => ({ ...editArticleStage(current, 7, variant.text), style: variant.style }))
    setArticleStyleComparison(null)
    onToast('已替换润色稿，请编辑、核对事实并重新确认', 'info')
  }

  const exportArticlePackage = async () => {
    if (articlePackageExporting || !articleWorkflow.approved[7] || articleWorkflow.stale[7]) return
    setArticlePackageExporting(true)
    try {
      if (saveTimer.current) clearTimeout(saveTimer.current)
      await persistSession({ sourceText, topic, pageCount, textPick, imagePick, storyboard, pages: pages.map((page) => ({ page: page.page, assetId: page.assetId, error: page.error })), sessionId, articleWorkflow })
      const blob = await exportGraphicArticlePackage()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${(topic.trim() || '公众号文章').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}-资料包.zip`
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      onToast('已导出 Markdown、排版预览与核验记录资料包', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '资料包导出失败', 'warning')
    } finally { setArticlePackageExporting(false) }
  }

  const approveArticleStage = () => {
    setArticleWorkflow(confirmArticleStage)
    onToast(articleWorkflow.stage === 8 ? '九阶段流程已完成；请仍自行核验事实并审核发布' : '本阶段已确认，可进入下一阶段', 'success')
  }

  const updateSource = (value: string) => {
    if (value === sourceText) return
    articleRevisionRef.current += 1
    articleAbortRef.current?.abort()
    setSourceText(value)
    setArticleWorkflow((current) => ({ ...invalidateArticleWorkflow(current), versions: [] }))
    setArticleCompareIds({ left: '', right: '' })
  }

  const updateTopic = (value: string) => {
    if (value === topic) return
    articleRevisionRef.current += 1
    articleAbortRef.current?.abort()
    setTopic(value)
    setArticleWorkflow((current) => ({ ...invalidateArticleWorkflow(current), versions: [] }))
    setArticleCompareIds({ left: '', right: '' })
  }

  const exportFinalArticle = () => {
    const text = articleWorkflow.drafts[7]?.trim()
    if (!text || !articleWorkflow.approved[7]) return
    const title = (topic.trim() || '公众号文章').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
    const url = URL.createObjectURL(new Blob([`# ${title}\n\n${articleWithSourceReferences(text, articleWorkflow.sources)}\n`], { type: 'text/markdown;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${title}.md`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    onToast('已导出 Markdown 文章', 'success')
  }

  const copyFinalArticle = async () => {
    const text = articleWorkflow.drafts[7]?.trim()
    if (!text || !articleWorkflow.approved[7]) return
    try { await navigator.clipboard.writeText(articleWithSourceReferences(text, articleWorkflow.sources)); onToast('已复制润色后的文章', 'success') }
    catch { onToast('复制失败，请检查浏览器剪贴板权限', 'warning') }
  }

  const exportArticleReview = () => {
    const article = articleWorkflow.drafts[7]?.trim()
    if (!article) return
    const reviews = getArticleParagraphReviews(article, articleWorkflow.paragraphReviews, articleWorkflow.sources)
    const report = {
      format: 'paipiange-article-review',
      version: 1,
      exportedAt: new Date().toISOString(),
      topic,
      article,
      articleProfile: { length: articleWorkflow.length, archetype: articleWorkflow.archetype },
      sources: articleWorkflow.sources,
      paragraphReviews: reviews,
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${(topic.trim() || '公众号文章').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)}-核验记录.json`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    onToast('已导出文章来源与人工核验记录', 'success')
  }

  const saveCurrentArticleVersion = () => {
    if (articleWorkflow.versions.length >= ARTICLE_VERSION_LIMIT) {
      onToast(`最多保留 ${ARTICLE_VERSION_LIMIT} 个版本，请先删除旧稿`, 'warning')
      return
    }
    const now = new Date()
    const version = {
      id: globalThis.crypto?.randomUUID?.() ?? `article-${now.getTime()}-${Math.random().toString(36).slice(2)}`,
      name: articleVersionName.trim() || `版本 ${now.toLocaleString('zh-CN', { hour12: false })}`,
      createdAt: now.toISOString(),
    }
    const next = saveArticleVersion(articleWorkflow, version)
    if (next === articleWorkflow) {
      onToast('请先确认当前润色稿，再保存版本', 'warning')
      return
    }
    setArticleWorkflow(next)
    setArticleVersionName('')
    onToast(`已保存版本「${version.name}」`, 'success')
  }

  const selectedArticleStylePreset = articleStylePresets.find((preset) => preset.id === selectedArticleStylePresetId)

  const applyArticleStylePreset = () => {
    if (!selectedArticleStylePreset) return
    articleRevisionRef.current += 1
    articleAbortRef.current?.abort()
    setArticleWorkflow((current) => ({
      ...invalidateArticleWorkflow(current),
      style: selectedArticleStylePreset.style,
      styleInstruction: selectedArticleStylePreset.styleInstruction,
      length: selectedArticleStylePreset.length,
      archetype: selectedArticleStylePreset.archetype,
    }))
    onToast(`已套用「${selectedArticleStylePreset.name}」，相关阶段需重新确认`, 'info')
  }

  const persistArticleStylePreset = async (updateSelected: boolean) => {
    if (updateSelected && !selectedArticleStylePreset) return
    const name = articleStylePresetName.trim()
    if (!name) {
      onToast('请先填写风格预设名称', 'warning')
      return
    }
    setArticleStylePresetBusy(true)
    try {
      const result = await saveGraphicArticleStylePreset({
        ...(updateSelected ? { id: selectedArticleStylePreset?.id } : {}),
        name,
        style: articleWorkflow.style,
        styleInstruction: articleWorkflow.styleInstruction,
        length: articleWorkflow.length,
        archetype: articleWorkflow.archetype,
      })
      setArticleStylePresets(result.presets)
      setSelectedArticleStylePresetId(result.preset.id)
      setArticleStylePresetName(result.preset.name)
      setArticleStylePresetError('')
      onToast(updateSelected ? '风格预设已更新' : `已保存风格预设「${result.preset.name}」`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '风格预设保存失败', 'warning')
    } finally {
      setArticleStylePresetBusy(false)
    }
  }

  const removeArticleStylePreset = async () => {
    if (!selectedArticleStylePreset) return
    if (!window.confirm(`确定删除风格预设「${selectedArticleStylePreset.name}」？`)) return
    setArticleStylePresetBusy(true)
    try {
      const presets = await deleteGraphicArticleStylePreset(selectedArticleStylePreset.id)
      setArticleStylePresets(presets)
      setSelectedArticleStylePresetId('')
      setArticleStylePresetName('')
      setArticleStylePresetError('')
      onToast('风格预设已删除', 'info')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '风格预设删除失败', 'warning')
    } finally {
      setArticleStylePresetBusy(false)
    }
  }

  const restoreSavedArticleVersion = (id: string) => {
    articleRevisionRef.current += 1
    articleAbortRef.current?.abort()
    setArticleWorkflow((current) => restoreArticleVersion(current, id))
    onToast('已载入历史稿；请重新确认后再导出或同步', 'info')
  }

  const removeSavedArticleVersion = (id: string, name: string) => {
    if (!window.confirm(`确定删除版本「${name}」？删除后无法恢复。`)) return
    setArticleWorkflow((current) => deleteArticleVersion(current, id))
    setArticleCompareIds((current) => ({ left: current.left === id ? '' : current.left, right: current.right === id ? '' : current.right }))
    onToast(`已删除版本「${name}」`, 'info')
  }

  const saveFinalArticle = async () => {
    const content = articleWorkflow.drafts[7]?.trim()
    if (!content || !articleWorkflow.approved[7]) return
    try {
      await createCreation({ studio: 'article', title: topic.trim() || '公众号文章', topic: topic.trim(), content: articleWithSourceReferences(content, articleWorkflow.sources), style: articleWorkflow.style, requirement: '九阶段公众号长文工作流成稿', status: 'draft' })
      onToast('文章已保存到作品库草稿', 'success')
    } catch (cause) { onToast(cause instanceof Error ? cause.message : '保存作品失败', 'warning') }
  }

  const handleSuggestTopics = async () => {
    setSuggesting(true)
    setSuggestions([])
    try {
      const result = await suggestInspirations({ topics: topic.trim() ? [topic.trim()] : [], count: 4 })
      setSuggestions(result)
      if (!result.length) onToast('暂未生成选题，请检查文字模型配置后重试', 'warning')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '选题推荐失败', 'warning')
    } finally {
      setSuggesting(false)
    }
  }

  const updateActivePage = (patch: Partial<StoryboardPage>) => {
    setPages((current) => current.map((item, index) => index === activeIndex
      ? { ...item, page: { ...item.page, ...patch } }
      : item))
    setStoryboard((current) => current ? {
      ...current,
      pages: current.pages.map((page, index) => index === activeIndex ? { ...page, ...patch } : page),
    } : current)
  }

  const generatePage = async (index: number) => {
    if (!imageBackend?.id) {
      onToast('请先在「设置中心 → 后端管理」添加一个图片后端', 'warning')
      return
    }
    const record = pages[index]
    if (!record) return
    const prompt = buildPagePrompt(record.page, pages.length)
    setPages((prev) => prev.map((p, i) => (i === index ? { ...p, busy: true, error: undefined } : p)))
    try {
      const queued = await enqueueImages({
        backendId: imageBackend.id,
        origin: {
          kind: 'graphic',
          id: sessionId,
          label: '公众号创作',
          state: { sessionId, pageIndex: index },
        },
        request: { prompt, count: 1, width: 1024, height: 1280, ...(imageModelId ? { model: imageModelId } : {}), ...(referenceImages.length ? { images: referenceImages } : {}) },
        pageIndex: index,
        sessionId,
      })
      const completed = await waitForTask(queued.id)
      const images = Array.isArray(completed.result.images)
        ? completed.result.images.filter((item): item is { id: string } => Boolean(item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'))
        : []
      const assetId = images[0]?.id
      setPages((prev) => prev.map((p, i) => (i === index ? { ...p, busy: false, assetId } : p)))
      if (assetId) onToast(`第 ${index + 1} 页底图已生成`, 'success')
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '生图失败'
      setPages((prev) => prev.map((p, i) => (i === index ? { ...p, busy: false, error: message } : p)))
      onToast(message, 'warning')
    }
  }

  const generateAll = async () => {
    if (!imageBackend?.id) {
      onToast('请先在「设置中心 → 后端管理」添加一个图片后端', 'warning')
      return
    }
    const pending = pages.map((_, i) => i).filter((i) => !pages[i].assetId && !pages[i].busy)
    if (!pending.length) return
    // 限流并发：3 个 worker 依次领取待生成页，避免串行 N×30s，也避免并发过高被网关限流。
    const CONCURRENCY = 3
    let cursor = 0
    const worker = async () => {
      while (cursor < pending.length) {
        const index = pending[cursor++]
        await generatePage(index)
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, () => worker()))
  }

  const exportZip = async () => {
    const ids = pages.filter((p) => p.assetId).map((p) => p.assetId as string)
    if (!ids.length) {
      onToast('请先生成至少一页底图', 'warning')
      return
    }
    try {
      const name = (topic.trim() || storyboard?.topic || '公众号分镜').slice(0, 40)
      const blob = await exportGraphicZip({ assetIds: ids, title: name })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${name}.zip`
      anchor.click()
      URL.revokeObjectURL(url)
      onToast(`已导出 ${ids.length} 页图片为 ZIP`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '导出失败', 'warning')
    }
  }

  const removePage = (index: number) => {
    setPages((prev) => prev.filter((_, i) => i !== index))
    setActiveIndex((cur) => (cur >= index ? Math.max(0, cur - 1) : cur))
  }

  const active = pages[activeIndex]
  const doneCount = pages.filter((p) => p.assetId).length

  return (
    <div className="pa-page pa-studio-page">
      <div className="pa-studio-heading">
        <button type="button" className="pa-icon-button" aria-label="返回" onClick={onBack}><ArrowLeft aria-hidden="true" size={19} /></button>
        <div><span className="pa-overline">WECHAT CREATION STUDIO</span><h1>公众号创作</h1><p>选题推荐后补充真实素材，再完成图文分镜、逐页校对与草稿同步；同步后仍需在公众号后台审核发布。</p></div>
      </div>

      <section className="pa-panel pa-graphic-article-workflow" aria-labelledby="pa-article-workflow-title">
        <div className="pa-graphic-section-head"><h2 id="pa-article-workflow-title">公众号长文工作流</h2><span className="pa-graphic-done">阶段 {articleWorkflow.stage + 1}/9 · {articleWorkflow.approved.filter(Boolean).length} 已确认</span></div>
        <p>按选题、读者、观点、大纲、标题、开篇、正文、润色、发布检查逐步协作；每步都需人工确认。模型输出不是事实核验或合规结论。</p>
        <div className="pa-graphic-article-steps" aria-label="长文创作阶段">
          {ARTICLE_WORKFLOW_STAGES.map((name, index) => <button type="button" key={name} data-current={index === articleWorkflow.stage} data-approved={articleWorkflow.approved[index]} data-stale={articleWorkflow.stale[index]} aria-current={index === articleWorkflow.stage ? 'step' : undefined} disabled={articleGenerating || !loaded || (index > articleWorkflow.stage && !articleWorkflow.approved.slice(0, index).every(Boolean))} onClick={() => setArticleWorkflow((current) => ({ ...current, stage: index }))}>{index + 1}. {name}{articleWorkflow.approved[index] ? ' ✓' : articleWorkflow.stale[index] ? ' · 待重审' : ''}</button>)}
        </div>
        <div className="pa-graphic-article-options">
          <label className="pa-field"><span>文章类型</span><select disabled={articleGenerating} value={articleWorkflow.archetype} onChange={(event) => { articleRevisionRef.current += 1; articleAbortRef.current?.abort(); setArticleWorkflow((current) => ({ ...invalidateArticleWorkflow(current), archetype: event.target.value as ArticleArchetype })) }}>{Object.entries(ARTICLE_ARCHETYPES).map(([id, archetype]) => <option key={id} value={id}>{archetype.label}</option>)}</select></label>
          <label className="pa-field"><span>目标篇幅</span><select disabled={articleGenerating} value={articleWorkflow.length} onChange={(event) => { articleRevisionRef.current += 1; articleAbortRef.current?.abort(); setArticleWorkflow((current) => ({ ...invalidateArticleWorkflow(current), length: event.target.value as ArticleLength })) }}>{Object.entries(ARTICLE_LENGTHS).map(([id, length]) => <option key={id} value={id}>{length.label} · {length.target}</option>)}</select></label>
          <label className="pa-field"><span>文章风格</span><select disabled={articleGenerating} value={articleWorkflow.style} onChange={(event) => { articleRevisionRef.current += 1; articleAbortRef.current?.abort(); setArticleWorkflow((current) => ({ ...invalidateArticleWorkflow(current), style: event.target.value as ArticleWorkflowState['style'] })) }}>{Object.entries(ARTICLE_STYLES).map(([id, style]) => <option key={id} value={id}>{style.label}</option>)}</select></label>
          <label className="pa-field"><span>自定义风格要求</span><input disabled={articleGenerating} maxLength={4000} value={articleWorkflow.styleInstruction} onChange={(event) => { articleRevisionRef.current += 1; articleAbortRef.current?.abort(); setArticleWorkflow((current) => ({ ...invalidateArticleWorkflow(current), styleInstruction: event.target.value })) }} placeholder="例如：句子简洁、面向初学者" /></label>
        </div>
        <p className="pa-graphic-article-profile-note">篇幅是生成目标而非硬性承诺；素材不足时应优先保证真实性与信息密度。</p>
        <div className="pa-graphic-article-style-library" aria-label="可复用文章风格">
          <div className="pa-graphic-section-head"><h3>可复用风格</h3><span>{articleStylePresets.length}/{ARTICLE_STYLE_PRESET_LIMIT}</span></div>
          {articleStylePresetError && <p className="pa-graphic-article-warning" role="status">风格库加载失败：{articleStylePresetError}</p>}
          <div className="pa-graphic-article-style-library__controls">
            <label className="pa-field"><span>已保存风格</span><select disabled={articleStylePresetBusy || articleStylePresets.length === 0} value={selectedArticleStylePresetId} onChange={(event) => {
              const id = event.target.value
              setSelectedArticleStylePresetId(id)
              const preset = articleStylePresets.find((item) => item.id === id)
              if (preset) setArticleStylePresetName(preset.name)
            }}><option value="">选择一个预设</option>{articleStylePresets.map((preset) => <option key={preset.id} value={preset.id}>{preset.name} · {ARTICLE_ARCHETYPES[preset.archetype].label} · {ARTICLE_LENGTHS[preset.length].label}</option>)}</select></label>
            <button type="button" className="pa-secondary-button" onClick={applyArticleStylePreset} disabled={!selectedArticleStylePreset || articleGenerating || articleStylePresetBusy}>套用</button>
          </div>
          <div className="pa-graphic-article-style-library__save">
            <label className="pa-field"><span>{selectedArticleStylePreset ? '预设名称' : '新预设名称'}</span><input maxLength={80} value={articleStylePresetName} onChange={(event) => setArticleStylePresetName(event.target.value)} placeholder="例如：品牌故事风格" /></label>
            <div className="pa-graphic-article-style-library__actions">
              <button type="button" className="pa-secondary-button" onClick={() => void persistArticleStylePreset(false)} disabled={articleStylePresetBusy || articleStylePresets.length >= ARTICLE_STYLE_PRESET_LIMIT || !articleStylePresetName.trim()}>另存为新预设</button>
              <button type="button" className="pa-secondary-button" onClick={() => void persistArticleStylePreset(true)} disabled={articleStylePresetBusy || !selectedArticleStylePreset || !articleStylePresetName.trim()}>更新所选预设</button>
              <button type="button" className="pa-secondary-button" onClick={() => void removeArticleStylePreset()} disabled={articleStylePresetBusy || !selectedArticleStylePreset}>删除</button>
            </div>
          </div>
          <small>预设保存在服务端设置中，可用于后续文章。套用后，已有阶段需要重新确认。</small>
        </div>
        <ArticleSourcesEditor sources={articleWorkflow.sources} disabled={articleGenerating || !loaded} onChange={(sources) => {
          articleRevisionRef.current += 1
          setArticleWorkflow((current) => ({ ...invalidateArticleWorkflow(current), sources }))
          onToast('文章来源已更新，请重新确认相关阶段', 'info')
        }} />
        <label className="pa-field"><span>{ARTICLE_WORKFLOW_STAGES[articleWorkflow.stage]}（可编辑，确认后进入下一步；最多 {ARTICLE_DRAFT_LIMIT} 字）</span><textarea disabled={articleGenerating} rows={8} maxLength={ARTICLE_DRAFT_LIMIT} value={articleWorkflow.drafts[articleWorkflow.stage] ?? ''} onChange={(event) => setArticleWorkflow((current) => editArticleStage(current, current.stage, event.target.value))} placeholder="生成结果会出现在这里，你也可以直接编写或修改。" /></label>
        {articleWorkflow.stale[articleWorkflow.stage] && <p className="pa-graphic-article-warning">前序内容已修改，本阶段为旧稿；请重新生成或人工更新并确认。</p>}
        {articleWorkflow.stage === 8 && articleWorkflow.drafts[7] && (() => { const check = inspectArticle(articleWorkflow.drafts[7], { length: articleWorkflow.length, archetype: articleWorkflow.archetype, sources: articleWorkflow.sources, paragraphReviews: articleWorkflow.paragraphReviews }); return <div className="pa-graphic-article-check" aria-live="polite"><strong>本地写作检查 · {check.characters} 字</strong>{check.checks.map((item) => <span key={item.id} data-status={item.status}><b>{item.label} · {item.status === 'pass' ? '通过规则检查' : item.status === 'warning' ? '建议处理' : '需人工检查'}</b>：{item.detail}</span>)}</div> })()}
        {articleWorkflow.stage === 8 && articleWorkflow.drafts[7] && <ArticleParagraphChecks
          text={articleWorkflow.drafts[7]}
          sources={articleWorkflow.sources}
          reviews={articleWorkflow.paragraphReviews}
          disabled={articleGenerating || !loaded}
          onChange={(paragraphReviews) => setArticleWorkflow((current) => ({
            ...current, paragraphReviews, approved: current.approved.map((approved, index) => index === 8 ? false : approved),
          }))}
        />}
        <div className="pa-graphic-article-actions">
          <button type="button" className="pa-primary-button" onClick={() => void generateArticleStage()} disabled={!loaded || articleGenerating || articleWorkflow.approved[articleWorkflow.stage]}><Sparkle aria-hidden="true" size={16} weight="fill" />{articleGenerating ? '生成中…' : articleWorkflow.drafts[articleWorkflow.stage] ? '重新生成本阶段' : '生成本阶段'}</button>
          {articleGenerating && <button type="button" className="pa-secondary-button" onClick={() => articleAbortRef.current?.abort()}>取消生成</button>}
          <button type="button" className="pa-secondary-button" onClick={approveArticleStage} disabled={!articleWorkflow.drafts[articleWorkflow.stage]?.trim() || articleWorkflow.approved[articleWorkflow.stage] || articleWorkflow.stale[articleWorkflow.stage] || articleGenerating || articleWorkflow.approved.slice(0, articleWorkflow.stage).some((approved) => !approved)}>{articleWorkflow.stage === 8 ? '确认完成' : '确认并进入下一阶段'}</button>
          {articleWorkflow.stage === 8 && articleWorkflow.drafts[7] && <button type="button" className="pa-secondary-button" onClick={exportArticleReview}>导出核验记录</button>}
          {articleWorkflow.approved[7] && <>
            <button type="button" className="pa-secondary-button" onClick={() => void copyFinalArticle()}>复制润色稿</button>
            <button type="button" className="pa-secondary-button" onClick={exportFinalArticle}>导出 Markdown</button>
            <button type="button" className="pa-secondary-button" onClick={() => void exportArticlePackage()} disabled={articlePackageExporting}>{articlePackageExporting ? '打包中…' : '导出长文资料包 ZIP'}</button>
            <button type="button" className="pa-secondary-button" onClick={saveCurrentArticleVersion} disabled={articleWorkflow.versions.length >= ARTICLE_VERSION_LIMIT}>保存文章版本</button>
            <button type="button" className="pa-secondary-button" onClick={() => void saveFinalArticle()}>保存到作品库</button>
            <button type="button" className="pa-primary-button" onClick={() => setPublishingArticle(true)}>同步长文到公众号草稿</button>
          </>}
          <span role="status" className="pa-graphic-save-state" data-state={articleSaveState} title={articleSaveMessage}>{articleSaveState === 'saving' ? '正在保存…' : articleSaveState === 'failed' ? articleSaveMessage || '保存失败，请刷新后重试' : '草稿已保存'}</span>
        </div>
        {articleWorkflow.stage === 7 && <div className="pa-graphic-article-style-compare-actions">
          <button type="button" className="pa-secondary-button" onClick={() => void compareArticleStyles()} disabled={!loaded || articleGenerating || articleWorkflow.approved.slice(0, 7).some((approved) => !approved)}>
            {articleGenerating ? '正在生成风格对照…' : '对比三种写作风格（3 次模型请求）'}
          </button>
          <span>仅在“润色”阶段启用；对照稿不会自动替换正文，选用后仍要人工编辑、核验并确认。</span>
        </div>}
        {articleStyleComparison && articleStyleComparison.signature === JSON.stringify({ topic, sourceText, drafts: articleWorkflow.drafts.slice(0, 7), style: articleWorkflow.style, styleInstruction: articleWorkflow.styleInstruction, length: articleWorkflow.length, archetype: articleWorkflow.archetype, sources: articleWorkflow.sources }) && <section className="pa-graphic-article-style-variants" aria-label="多风格文章对照">
          <div className="pa-graphic-section-head"><h3>多风格草稿对照</h3><span>选择草稿将替换当前润色稿</span></div>
          <div className="pa-graphic-article-style-variants__grid">{articleStyleComparison.variants.map((variant) => <article key={variant.style}>
            <h4>{ARTICLE_STYLES[variant.style].label}</h4>
            {variant.error ? <p role="status">{variant.error}</p> : <pre>{variant.text}</pre>}
            <button type="button" className="pa-secondary-button" disabled={!variant.text || articleGenerating} onClick={() => useArticleStyleVariant(variant)}>用此稿替换润色稿</button>
          </article>)}</div>
        </section>}
        {articleWorkflow.approved[7] && !articleWorkflow.stale[7] && <div className="pa-graphic-article-version-save">
          <label className="pa-field"><span>版本名称（可选）</span><input maxLength={80} value={articleVersionName} onChange={(event) => setArticleVersionName(event.target.value)} placeholder="例如：品牌故事版 / 精简版" /></label>
          <span>已保存 {articleWorkflow.versions.length}/{ARTICLE_VERSION_LIMIT} 个版本；只保存在当前公众号草稿中，已满时请先删除旧稿。</span>
        </div>}
        {articleWorkflow.versions.length > 0 && <section className="pa-graphic-article-versions" aria-label="文章历史版本">
          <div className="pa-graphic-section-head"><h3>文章版本</h3><span>{articleWorkflow.versions.length} 个已确认版本</span></div>
          <div className="pa-graphic-article-version-list">
            {articleWorkflow.versions.map((version) => <article className="pa-graphic-article-version" key={version.id}>
              <div><strong>{version.name}</strong><span>{version.createdAt ? new Date(version.createdAt).toLocaleString('zh-CN') : '时间未知'} · {version.content.length} 字 · {ARTICLE_STYLES[version.style].label} · {ARTICLE_ARCHETYPES[version.archetype].label} · {ARTICLE_LENGTHS[version.length].label}</span></div>
              <div className="pa-graphic-article-version-actions">
                <button type="button" className="pa-secondary-button" disabled={articleGenerating} onClick={() => restoreSavedArticleVersion(version.id)}>载入并复核</button>
                <button type="button" className="pa-secondary-button" onClick={() => removeSavedArticleVersion(version.id, version.name)}>删除</button>
              </div>
            </article>)}
          </div>
          {articleWorkflow.versions.length >= 2 && (() => {
            const leftId = articleCompareIds.left || articleWorkflow.versions[0]?.id || ''
            const rightId = articleCompareIds.right || articleWorkflow.versions[1]?.id || articleWorkflow.versions[0]?.id || ''
            const left = articleWorkflow.versions.find((version) => version.id === leftId)
            const right = articleWorkflow.versions.find((version) => version.id === rightId)
            return <div className="pa-graphic-article-compare">
              <div className="pa-graphic-section-head"><h3>并排比较</h3><span>对比保存稿；载入后需重新确认</span></div>
              <div className="pa-graphic-article-compare-pickers">
                <label className="pa-field"><span>左侧版本</span><select value={leftId} onChange={(event) => setArticleCompareIds((current) => ({ ...current, left: event.target.value }))}>{articleWorkflow.versions.map((version) => <option key={version.id} value={version.id}>{version.name}</option>)}</select></label>
                <label className="pa-field"><span>右侧版本</span><select value={rightId} onChange={(event) => setArticleCompareIds((current) => ({ ...current, right: event.target.value }))}>{articleWorkflow.versions.map((version) => <option key={version.id} value={version.id}>{version.name}</option>)}</select></label>
              </div>
              <div className="pa-graphic-article-compare-columns">
                {[left, right].map((version, index) => <article key={`${index}-${version?.id ?? 'empty'}`}><h4>{version?.name ?? '版本'}</h4><pre>{version?.content ?? ''}</pre></article>)}
              </div>
            </div>
          })()}
        </section>}
      </section>

      <div className="pa-graphic-layout">
        {/* 左栏：素材与参数 */}
        <section className="pa-panel pa-graphic-params">
          <SectionHeading title="素材与参数" />
          <label className="pa-field">
            <span>主题</span>
            <input disabled={articleGenerating} value={topic} onChange={(e) => updateTopic(e.target.value)} maxLength={80} placeholder="例如：一段值得分享的真实故事" />
          </label>
          <button type="button" className="pa-secondary-button pa-graphic-suggest" onClick={() => void handleSuggestTopics()} disabled={suggesting}>
            <Lightbulb aria-hidden="true" size={17} />{suggesting ? '正在推荐选题…' : 'AI 推荐选题'}
          </button>
          {suggestions.length > 0 && (
            <div className="pa-graphic-suggestions" aria-label="AI 推荐选题">
              {suggestions.map((item) => (
                <button key={item.id} type="button" onClick={() => { updateTopic(item.title); setSuggestions([]); onToast('选题已填入，请补充真实素材后再生成分镜', 'info') }}>
                  <strong>{item.title}</strong><span>{item.description}</span>
                </button>
              ))}
            </div>
          )}
          <label className="pa-field">
            <span>素材文本（粘贴清单/原文）</span>
            <textarea disabled={articleGenerating} maxLength={40000} value={sourceText} onChange={(e) => updateSource(e.target.value)} onPaste={handlePasteReference} placeholder="粘贴真实故事、资料或原文；事实不完整处会提示待核实，也可 Ctrl+V 粘贴参考图" />
          </label>
          {referenceImages.length > 0 && (
            <div className="pa-graphic-ref-list">
              {referenceImages.map((img, index) => (
                <div key={index} className="pa-graphic-ref-item">
                  <img src={img} alt={`参考图 ${index + 1}`} className="pa-graphic-ref-preview" />
                  <button type="button" className="pa-icon-button pa-graphic-ref-remove" aria-label={`移除参考图 ${index + 1}`} title="移除" onClick={() => removeReference(index)}><X aria-hidden="true" size={14} /></button>
                </div>
              ))}
            </div>
          )}
          {referenceImages.length > 0 && <small>参考图将作为每页生图的图生图参考（延续图中风格/元素）。</small>}
          <label className="pa-field">
            <span>页数</span>
            <select value={pageCount} onChange={(e) => setPageCount(Number(e.target.value))}>
              {[2, 3, 4, 5, 6, 8].map((n) => <option key={n} value={n}>{n} 页</option>)}
            </select>
          </label>
          <label className="pa-field">
            <span>文字模型（拆页用）</span>
            <GroupedModelPicker
              groups={textGroups}
              value={textPick}
              onChange={setTextPick}
              placeholder="选择文字模型"
              emptyHint="暂无文字后端，去设置中心添加"
              onAdd={onOpenSettings}
            />
          </label>
          <label className="pa-field">
            <span>图片模型（生底图用）</span>
            <GroupedModelPicker
              groups={imageGroups}
              value={imagePick}
              onChange={setImagePick}
              placeholder="选择图片模型"
              emptyHint="暂无图片后端，去设置中心添加"
              onAdd={onOpenSettings}
            />
          </label>
          <button type="button" className="pa-primary-button" onClick={handleBreakdown} disabled={breaking || !sourceText.trim()}>
            <Sparkle aria-hidden="true" size={17} weight="fill" />{breaking ? '拆页中…' : 'AI 拆页'}
          </button>
        </section>

        {/* 中栏：分镜页卡 */}
        <section className="pa-panel pa-graphic-pages">
          <SectionHeading title={`分镜页卡（${pages.length}）`} right={<span className="pa-graphic-done">{doneCount}/{pages.length} 已生图</span>} />
          {pages.length === 0 ? (
            <div className="pa-graphic-empty">粘贴素材后点击「AI 拆页」，这里会列出可独立生成的多页竖图分镜。</div>
          ) : (
            <div className="pa-graphic-page-list">
              {pages.map((rec, i) => (
                <button
                  key={i}
                  type="button"
                  className="pa-graphic-page-card"
                  data-active={i === activeIndex}
                  onClick={() => setActiveIndex(i)}
                >
                  <span className="pa-graphic-page-card__no">P{String(i + 1).padStart(2, '0')}</span>
                  <span className="pa-graphic-page-card__body">
                    <strong>{rec.page.title || '（无标题）'}</strong>
                    <small>{rec.page.page_type}{rec.assetId ? ' · 已生图' : rec.busy ? ' · 生成中…' : ''}</small>
                  </span>
                  {rec.assetId && <span className="pa-graphic-page-card__ok">✓</span>}
                  <span className="pa-graphic-page-card__del" role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); removePage(i) }} onKeyDown={(e) => e.key === 'Enter' && (e.stopPropagation(), removePage(i))} title="删除此页"><TrashSimple aria-hidden="true" size={14} /></span>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* 右栏：当前页预览 */}
        <section className="pa-panel pa-graphic-canvas">
          <SectionHeading title="当前页预览" />
          {!active ? (
            <div className="pa-graphic-empty">选择或生成分镜后，这里预览当前页的插画底图与文字层。</div>
          ) : (
            <div className="pa-graphic-preview">
              <div className="pa-graphic-preview__stage">
                {active.assetId ? (
                  <img src={assetUrl(active.assetId)} alt={`第 ${activeIndex + 1} 页底图`} className="pa-graphic-preview__img" />
                ) : (
                  <div className="pa-graphic-preview__placeholder"><ImageSquare aria-hidden="true" size={40} weight="duotone" /><span>{active.busy ? '生成中…' : '尚未生成底图'}</span></div>
                )}
              </div>
              {active.error && <p className="pa-graphic-error">{active.error}</p>}
              <div className="pa-graphic-preview__meta">
                <span className="pa-status-badge" data-status="draft">{active.page.page_type}</span>
                {active.page.disclaimer && <small>{active.page.disclaimer}</small>}
              </div>
              <p className="pa-graphic-preview__brief">{active.page.visual_brief || active.page.title}</p>
              <details className="pa-graphic-page-editor">
                <summary>校对本页文案</summary>
                <label className="pa-field"><span>页面标题</span><input value={active.page.title} maxLength={80} onChange={(event) => updateActivePage({ title: event.target.value })} /></label>
                <label className="pa-field"><span>页面副标题</span><textarea value={active.page.subtitle} maxLength={240} rows={3} onChange={(event) => updateActivePage({ subtitle: event.target.value })} /></label>
                <label className="pa-field"><span>画面说明</span><textarea value={active.page.visual_brief} maxLength={500} rows={3} onChange={(event) => updateActivePage({ visual_brief: event.target.value })} /></label>
              </details>
              <div className="pa-graphic-preview__actions">
                <button type="button" className="pa-primary-button" onClick={() => generatePage(activeIndex)} disabled={active.busy}>
                  <Sparkle aria-hidden="true" size={16} weight="fill" />{active.busy ? '生成中…' : active.assetId ? '重新生成底图' : '生成此页底图'}
                </button>
                {active.assetId && (
                  <>
                    <a className="pa-secondary-button" href={absoluteAssetUrl(active.assetId)} target="_blank" rel="noreferrer"><ArrowSquareOut aria-hidden="true" size={16} />打开</a>
                    <a className="pa-secondary-button" href={assetUrl(active.assetId)} download target="_blank" rel="noreferrer"><DownloadSimple aria-hidden="true" size={16} />下载</a>
                  </>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* 底部批量操作栏 */}
      {pages.length > 0 && (
        <div className="pa-graphic-toolbar">
          <button type="button" className="pa-primary-button" onClick={generateAll} disabled={pages.some((p) => p.busy)}>
            <Sparkle aria-hidden="true" size={16} weight="fill" />批量生图（跳过已生成）
          </button>
          <button type="button" className="pa-secondary-button" onClick={exportZip} disabled={doneCount === 0}>
            <DownloadSimple aria-hidden="true" size={16} />导出 ZIP
          </button>
          <button type="button" className="pa-primary-button" onClick={() => setPublishing(true)} disabled={doneCount === 0 || publishing}>
            <PaperPlaneTilt aria-hidden="true" size={16} />同步公众号草稿
          </button>
          {warnings.length > 0 && (
            <div className="pa-graphic-warnings">
              {warnings.map((w, i) => <span key={i}>⚠ {w}</span>)}
            </div>
          )}
        </div>
      )}
      {publishing && (
        <GraphicPublishModal
          pages={pages.filter((page): page is PageRecord & { assetId: string } => Boolean(page.assetId))}
          initialTitle={topic || storyboard?.topic || ''}
          onClose={() => setPublishing(false)}
          onToast={onToast}
        />
      )}
      {publishingArticle && articleWorkflow.approved[7] && !articleWorkflow.stale[7] && (
        <ArticleDraftModal
          title={topic || '公众号文章'}
          content={articleWithSourceReferences(articleWorkflow.drafts[7], articleWorkflow.sources)}
          onClose={() => setPublishingArticle(false)}
          onToast={onToast}
        />
      )}
    </div>
  )
}

function SectionHeading({ title, right }: { title: string; right?: React.ReactNode }) {
  return (
    <div className="pa-graphic-section-head">
      <h2>{title}</h2>
      {right}
    </div>
  )
}
