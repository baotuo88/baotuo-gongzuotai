import {
  CaretDown,
  CaretUp,
  ClockCounterClockwise,
  GearSix,
  Palette,
  Sparkle,
  Stack,
  Trash,
  UploadSimple,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BUILTIN_COMIC_STYLES, DEFAULT_COMIC_STYLE_ID } from '../../../shared/comic/builtinStyles'
import { hasEffectiveComicInput } from '../../../shared/comic/validation'
import { decodePick, encodePick, GroupedModelPicker, type ModelGroup } from '../GroupedModelPicker'
import {
  buildComicImageGroups,
  buildComicTextGroups,
  getComicMissingKeyWarning,
  inferEngineFromImagePick,
  resolveComicDefaultPicks,
  saveLastComicModelPicks,
  STORYDIFFUSION_GROUP_ID,
} from './comicModels'
import {
  assetUrl,
  deleteComicProject,
  deleteComicStyle,
  duplicateComicStyle,
  enqueueComic,
  enqueueComicBatch,
  getComicCapabilities,
  getComicProject,
  importComicProjectJson,
  listBackends,
  listComicCharacters,
  listComicProjects,
  listComicStyles,
  listComicWorkflows,
  updateComicStyle,
  type Backend,
} from '../hostClient'
import { formatLocalTime } from '../primitives'
import { ComicEditor } from './ComicEditor'
import { ComicEngineSettings } from './ComicEngineSettings'
import { ComicPreview } from './ComicPreview'
import { ComicStylePicker } from './ComicStylePicker'
import comicStudioStyles from './comicStudio.css?raw'
import { CustomStyleEditor } from './CustomStyleEditor'
import { SourceEditor } from './SourceEditor'
import { StyleImportModal } from './StyleImportModal'
import type {
  BackendCapabilities,
  ComicAspectRatio,
  ComicCharacterMode,
  ComicCharacterPreset,
  ComicEngineKind,
  ComicPanelRecord,
  ComicProjectRecord,
  ComicPublishPlatform,
  ComicRewriteMode,
  ComicStyleDefinition,
  ComicStyleSelection,
  ComicTextPlacement,
  ComicToast,
  ComicWorkflowRecord,
  SourceBlock,
} from './types'

const PAGE_COUNT_PRESETS: Array<number | 'auto'> = ['auto', 1, 4, 6, 8, 12]
const ASPECT_RATIOS: ComicAspectRatio[] = ['1:1', '3:4', '9:16', '16:9']

export function ComicStudioPage({
  targetProjectId,
  onOpenSettings,
  onToast,
}: {
  targetProjectId?: string | null
  onOpenSettings: () => void
  onToast: ComicToast
}) {
  // 输入状态
  const [textValue, setTextValue] = useState('')
  const [imageBlocks, setImageBlocks] = useState<SourceBlock[]>([])
  const [manualImageNotes, setManualImageNotes] = useState('')

  // 画风状态（默认暖粉情侣）
  const [builtinStyles, setBuiltinStyles] = useState<ComicStyleDefinition[]>([...BUILTIN_COMIC_STYLES])
  const [savedStyles, setSavedStyles] = useState<ComicStyleDefinition[]>([])
  const [styleSelection, setStyleSelection] = useState<ComicStyleSelection>({
    mode: 'builtin',
    styleId: DEFAULT_COMIC_STYLE_ID,
  })
  const [editingStyle, setEditingStyle] = useState<ComicStyleDefinition | null>(null)
  const [showImportModal, setShowImportModal] = useState(false)

  // 基础参数（默认 6 张、3:4、中文对白、智能改编、生成发布文案）
  const [pageCount, setPageCount] = useState<number | 'auto'>(6)
  const [customCountInput, setCustomCountInput] = useState('')
  const [aspectRatio, setAspectRatio] = useState<ComicAspectRatio>('3:4')
  const [advancedOpen, setAdvancedOpen] = useState(false)

  // 高级设置（折叠默认关闭，记忆上次选择）
  const [engine, setEngine] = useState<ComicEngineKind>('online')
  const [textPick, setTextPick] = useState('')
  const [visionPick, setVisionPick] = useState('')
  const [imagePick, setImagePick] = useState('')
  const [workflowId, setWorkflowId] = useState<string | null>(null)
  const [rewriteMode, setRewriteMode] = useState<ComicRewriteMode>('auto')
  const [characterMode, setCharacterMode] = useState<ComicCharacterMode>('auto')
  const [fixedCharacterIds, setFixedCharacterIds] = useState<string[]>([])
  const [dialogue, setDialogue] = useState(true)
  const [textPlacement, setTextPlacement] = useState<ComicTextPlacement>('bottom')
  const [generateCopywriting, setGenerateCopywriting] = useState(true)
  const [previewStoryboardOnly, setPreviewStoryboardOnly] = useState(false)
  const [platform, setPlatform] = useState<ComicPublishPlatform>('xiaohongshu')
  const [extraRequirement, setExtraRequirement] = useState('')

  // 后端与能力状态
  const [backends, setBackends] = useState<Backend[]>([])
  const [workflows, setWorkflows] = useState<ComicWorkflowRecord[]>([])
  const [characters, setCharacters] = useState<ComicCharacterPreset[]>([])
  const [capabilities, setCapabilities] = useState<BackendCapabilities | null>(null)
  const [sdModelId, setSdModelId] = useState('SG161222/RealVisXL_V4.0')
  const [hostConnected, setHostConnected] = useState(true)
  const [hostError, setHostError] = useState('')

  // 当前作品与弹窗
  const [project, setProject] = useState<ComicProjectRecord | null>(null)
  const [historyList, setHistoryList] = useState<ComicProjectRecord[]>([])
  const [showHistory, setShowHistory] = useState(false)
  const [showEngineModal, setShowEngineModal] = useState(false)
  const [showBatchModal, setShowBatchModal] = useState(false)
  const [batchText, setBatchText] = useState('')
  const [editingPanel, setEditingPanel] = useState<ComicPanelRecord | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submitLockRef = useRef(false)
  const importProjectInputRef = useRef<HTMLInputElement>(null)

  const refreshStyles = useCallback(async () => {
    try {
      const res = await listComicStyles()
      setBuiltinStyles(res.builtin)
      setSavedStyles(res.saved)
    } catch {
      // keep local builtin defaults when offline
    }
  }, [])

  const refreshMeta = useCallback(async () => {
    try {
      const parsedImage = decodePick(imagePick)
      const [bks, wfs, chars, caps] = await Promise.all([
        listBackends(),
        listComicWorkflows(),
        listComicCharacters(),
        getComicCapabilities({
          engine,
          textBackendId: decodePick(textPick)?.groupId,
          visionBackendId: decodePick(visionPick)?.groupId,
          imageBackendId: parsedImage && parsedImage.groupId !== STORYDIFFUSION_GROUP_ID ? parsedImage.groupId : undefined,
          workflowId: workflowId ?? undefined,
        }),
      ])
      setBackends(bks)
      setWorkflows(wfs)
      setCharacters(chars)
      setCapabilities(caps.capabilities)
      if (caps.storyDiffusion?.modelId) setSdModelId(caps.storyDiffusion.modelId)
      setHostConnected(true)
      setHostError('')
    } catch (cause) {
      setHostConnected(false)
      setHostError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [engine, textPick, visionPick, imagePick, workflowId])

  // 初始加载：恢复偏好、画风、历史中最近的活跃作品
  useEffect(() => {
    let cancelled = false
    void refreshStyles()
    Promise.all([
      getComicCapabilities(),
      listBackends(),
      listComicWorkflows(),
      listComicCharacters(),
      listComicProjects({ limit: 20 }),
    ])
      .then(([caps, bks, wfs, chars, projects]) => {
        if (cancelled) return
        setHostConnected(true)
        setHostError('')
        setBackends(bks)
        setWorkflows(wfs)
        setCharacters(chars)
        setCapabilities(caps.capabilities)
        setHistoryList(projects)

        const prefs = caps.prefs ?? {}
        const currentSdModel = caps.storyDiffusion?.modelId || 'SG161222/RealVisXL_V4.0'
        setSdModelId(currentSdModel)

        const resolvedPicks = resolveComicDefaultPicks(bks, prefs, currentSdModel)
        setTextPick(resolvedPicks.textPick)
        setVisionPick(resolvedPicks.visionPick)
        setImagePick(resolvedPicks.imagePick)
        setEngine(resolvedPicks.engine)
        if (typeof prefs.workflowId === 'string' && prefs.workflowId) setWorkflowId(prefs.workflowId)
        if (prefs.aspectRatio === '1:1' || prefs.aspectRatio === '3:4' || prefs.aspectRatio === '9:16' || prefs.aspectRatio === '16:9') {
          setAspectRatio(prefs.aspectRatio)
        }
        if (prefs.rewriteMode === 'auto' || prefs.rewriteMode === 'faithful' || prefs.rewriteMode === 'viral') {
          setRewriteMode(prefs.rewriteMode)
        }
        if (prefs.platform === 'wechat' || prefs.platform === 'xiaohongshu' || prefs.platform === 'zhihu' || prefs.platform === 'toutiao' || prefs.platform === 'other') {
          setPlatform(prefs.platform)
        }

        if (targetProjectId) {
          const hit = projects.find((p) => p.id === targetProjectId)
          if (hit) setProject(hit)
          else void getComicProject(targetProjectId).then((r) => !cancelled && setProject(r.project)).catch(() => {})
        } else if (projects[0]) {
          // 离开页面或重启后自动恢复最近作品（含进行中状态）
          setProject(projects[0])
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setHostConnected(false)
          setHostError(cause instanceof Error ? cause.message : String(cause))
        }
      })
    return () => { cancelled = true }
  }, [targetProjectId, refreshStyles])

  // 当模型/引擎切换时刷新能力矩阵
  useEffect(() => {
    void refreshMeta()
  }, [refreshMeta])

  // 轮询进行中的漫画作品状态（支持退出/重启后自动恢复进度和部分出图预览）
  useEffect(() => {
    if (!project) return
    if (!['queued', 'running', 'paused'].includes(project.status)) return
    const timer = window.setInterval(() => {
      void getComicProject(project.id)
        .then((res) => {
          setProject(res.project)
          if (!['queued', 'running', 'paused'].includes(res.project.status)) {
            void listComicProjects({ limit: 20 }).then(setHistoryList).catch(() => {})
          }
        })
        .catch(() => {})
    }, 1500)
    return () => window.clearInterval(timer)
  }, [project?.id, project?.status])

  const textGroups: ModelGroup[] = useMemo(() => buildComicTextGroups(backends), [backends])
  const imageGroups: ModelGroup[] = useMemo(
    () => buildComicImageGroups(backends, sdModelId),
    [backends, sdModelId],
  )
  const missingKeyWarning = useMemo(
    () => getComicMissingKeyWarning(backends, textPick, imagePick),
    [backends, textPick, imagePick],
  )

  const handleSelectTextPick = (next: string) => {
    setTextPick(next)
    saveLastComicModelPicks({ textPick: next, visionPick, imagePick, engine })
  }

  const handleSelectVisionPick = (next: string) => {
    setVisionPick(next)
    saveLastComicModelPicks({ textPick, visionPick: next, imagePick, engine })
  }

  const handleSelectImagePick = (next: string) => {
    const nextEngine = inferEngineFromImagePick(next, backends, engine)
    setImagePick(next)
    setEngine(nextEngine)
    if (nextEngine === 'storydiffusion' && typeof pageCount === 'number' && pageCount < 3) {
      setPageCount(6)
    }
    saveLastComicModelPicks({ textPick, visionPick, imagePick: next, engine: nextEngine })
  }

  const handleEngineSwitch = (nextEngine: ComicEngineKind) => {
    setEngine(nextEngine)
    let nextImagePick = imagePick
    if (nextEngine === 'storydiffusion') {
      nextImagePick = encodePick(STORYDIFFUSION_GROUP_ID, sdModelId)
      if (typeof pageCount === 'number' && pageCount < 3) setPageCount(6)
    } else {
      const targetKind = nextEngine === 'comfyui' ? 'comfyui' : 'llm-image'
      const curDecoded = decodePick(imagePick)
      const curBackend = curDecoded ? backends.find((b) => b.id === curDecoded.groupId) : undefined
      if (!curBackend || curBackend.kind !== targetKind) {
        const match = backends.find((b) => b.kind === targetKind)
        if (match) {
          const m = match.kind === 'comfyui'
            ? (match.comfyui?.checkpoint || match.comfyui?.server || '默认工作流')
            : (match.llm?.model || match.llm?.models?.[0] || '')
          nextImagePick = m ? encodePick(match.id, m) : ''
        } else {
          nextImagePick = ''
        }
      }
    }
    setImagePick(nextImagePick)
    saveLastComicModelPicks({ textPick, visionPick, imagePick: nextImagePick, engine: nextEngine })
  }

  const combinedBlocks = useMemo<SourceBlock[]>(() => {
    const blocks: SourceBlock[] = []
    if (textValue.trim()) {
      blocks.push({ id: 'src-text-main', type: 'text', order: 0, text: textValue })
    }
    imageBlocks.forEach((b, idx) => {
      blocks.push({ ...b, order: blocks.length + idx })
    })
    return blocks
  }, [textValue, imageBlocks])

  const hasValidInput = hasEffectiveComicInput(combinedBlocks)
  const hasOnlyContentImages = !textValue.trim() && imageBlocks.some((b) => (b.purpose ?? 'content') === 'content')
  const needsVisionNotice = hasOnlyContentImages && capabilities !== null && !capabilities.vision
  const missingModels = hostConnected && capabilities !== null && (!capabilities.text || (!previewStoryboardOnly && !capabilities.textToImage))

  const handleGenerate = async () => {
    if (submitLockRef.current || submitting || !hasValidInput) return
    submitLockRef.current = true
    setSubmitting(true)
    try {
      const parsedText = decodePick(textPick)
      const parsedVision = decodePick(visionPick)
      const parsedImage = decodePick(imagePick)
      const imageBackendId = parsedImage && parsedImage.groupId !== STORYDIFFUSION_GROUP_ID ? parsedImage.groupId : undefined
      const imageModel = parsedImage && parsedImage.groupId !== STORYDIFFUSION_GROUP_ID ? parsedImage.model : undefined
      saveLastComicModelPicks({ textPick, visionPick, imagePick, engine })

      const res = await enqueueComic({
        idempotencyKey: `comic-ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        sourceBlocks: combinedBlocks,
        style: styleSelection,
        pageCount,
        aspectRatio,
        rewriteMode,
        dialogue,
        textPlacement: dialogue ? textPlacement : 'none',
        generateCopywriting,
        generateCover: true,
        characterMode,
        fixedCharacterIds: characterMode === 'fixed' ? fixedCharacterIds : [],
        extraRequirement: extraRequirement.trim() || undefined,
        platform,
        previewStoryboardOnly,
        manualImageNotes: manualImageNotes.trim() || undefined,
        textBackendId: parsedText?.groupId,
        textModel: parsedText?.model,
        visionBackendId: parsedVision?.groupId,
        visionModel: parsedVision?.model,
        imageBackendId,
        imageModel,
        engine,
        workflowId: engine === 'comfyui' ? workflowId : null,
      })
      setProject(res.project)
      setHistoryList((prev) => [res.project, ...prev.filter((p) => p.id !== res.project.id)])
      onToast(
        previewStoryboardOnly ? '已提交分镜策划任务，稍后可先审阅分镜再出图' : '漫画任务已提交，正在按阶段生成…',
        'success',
      )
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '提交生成失败', 'warning')
    } finally {
      setSubmitting(false)
      submitLockRef.current = false
    }
  }

  const handleBatchSubmit = async () => {
    const stories = batchText
      .split(/\n-{3,}\n|\n{3,}/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (stories.length === 0) {
      onToast('请输入至少一条故事（多条之间用空两行或 --- 分隔）', 'warning')
      return
    }
    try {
      const parsedText = decodePick(textPick)
      const parsedImage = decodePick(imagePick)
      const imageBackendId = parsedImage && parsedImage.groupId !== STORYDIFFUSION_GROUP_ID ? parsedImage.groupId : undefined
      const imageModel = parsedImage && parsedImage.groupId !== STORYDIFFUSION_GROUP_ID ? parsedImage.model : undefined
      const res = await enqueueComicBatch({
        items: stories.map((text, idx) => ({ title: `批量故事 #${idx + 1}`, text })),
        baseRequest: {
          style: styleSelection,
          pageCount,
          aspectRatio,
          rewriteMode,
          dialogue,
          textPlacement: dialogue ? textPlacement : 'none',
          generateCopywriting,
          platform,
          engine,
          textBackendId: parsedText?.groupId,
          textModel: parsedText?.model,
          imageBackendId,
          imageModel,
          workflowId: engine === 'comfyui' ? workflowId : null,
        },
      })
      setShowBatchModal(false)
      setBatchText('')
      const updatedList = await listComicProjects({ limit: 20 })
      setHistoryList(updatedList)
      if (updatedList[0]) setProject(updatedList[0])
      onToast(`已将 ${res.created.length} 个故事加入漫画生成队列`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '批量提交失败', 'warning')
    }
  }

  const openHistory = async () => {
    setShowHistory(true)
    try {
      setHistoryList(await listComicProjects({ limit: 50 }))
    } catch { /* ignore */ }
  }

  return (
    <>
      <style>{comicStudioStyles}</style>
      <div className="pa-comic">
        {/* 顶栏 */}
        <header className="pa-comic__header">
          <div className="pa-comic__title-group">
            <h1><Palette size={22} weight="duotone" aria-hidden="true" />手绘漫画</h1>
            <p>把文字、图片、图文一键变成中文手绘漫画与可发布文案</p>
          </div>
          <div className="pa-comic__header-actions">
            <button type="button" className="pa-comic__btn" onClick={() => void openHistory()}>
              <ClockCounterClockwise size={17} aria-hidden="true" />我的作品 ({historyList.length})
            </button>
            <button type="button" className="pa-comic__btn" onClick={() => setShowBatchModal(true)}>
              <Stack size={17} aria-hidden="true" />批量生成
            </button>
            <button type="button" className="pa-comic__btn" onClick={() => setShowEngineModal(true)}>
              <GearSix size={17} aria-hidden="true" />引擎与工作流
            </button>
          </div>
        </header>

        {/* 未配置模型可操作引导 */}
        {!hostConnected ? (
          <div className="pa-comic__alert" data-tone="danger" role="status">
            <span>
              服务未连接，当前无法提交漫画生成任务。请确认拍片哥工作台服务正在运行。
              {hostError ? `（详情：${hostError}）` : ''}
            </span>
            <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => void refreshMeta()}>
              重试连接
            </button>
          </div>
        ) : missingModels && (
          <div className="pa-comic__alert" role="status">
            <span>
              <WarningCircle size={16} aria-hidden="true" style={{ verticalAlign: -3, marginRight: 6 }} />
              {!capabilities?.text
                ? '尚未配置可用的文字模型（用于策划分镜与中文文案）。'
                : engine === 'storydiffusion'
                  ? 'StoryDiffusion 推理服务未就绪或未连接，请先在「引擎与工作流」启动并测试连接，或切换在线/ComfyUI 引擎。'
                  : '尚未配置可用的图片模型或 ComfyUI 后端。'}
            </span>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="pa-comic__btn pa-comic__btn--primary pa-comic__btn--sm" onClick={onOpenSettings}>
                去配置模型
              </button>
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => setShowEngineModal(true)}>
                引擎设置
              </button>
            </div>
          </div>
        )}

        {/* 主体左右双栏（窄屏自动上下堆叠） */}
        <div className="pa-comic__workspace">
          {/* 左栏：输入 + 画风 + 数量/比例 + 折叠高级设置 + 一键生成 */}
          <div className="pa-comic__col">
            <SourceEditor
              textValue={textValue}
              onTextChange={setTextValue}
              imageBlocks={imageBlocks}
              onImageBlocksChange={setImageBlocks}
              manualImageNotes={manualImageNotes}
              onManualImageNotesChange={setManualImageNotes}
              needsVisionNotice={needsVisionNotice}
              onToast={onToast}
            />

            <ComicStylePicker
              builtinStyles={builtinStyles}
              savedStyles={savedStyles}
              selection={styleSelection}
              onSelect={setStyleSelection}
              onDuplicate={async (style) => {
                try {
                  const copy = await duplicateComicStyle(style.id)
                  await refreshStyles()
                  setStyleSelection({ mode: 'saved', styleId: copy.id })
                  onToast(`已复制为我的风格「${copy.name}」`, 'success')
                } catch (cause) {
                  onToast(cause instanceof Error ? cause.message : '复制失败', 'warning')
                }
              }}
              onToggleFavorite={async (style) => {
                try {
                  await updateComicStyle(style.id, { isFavorite: !style.isFavorite })
                  await refreshStyles()
                } catch (cause) {
                  onToast(cause instanceof Error ? cause.message : '更新收藏失败', 'warning')
                }
              }}
              onDeleteSaved={async (style) => {
                if (!window.confirm(`确定删除我的风格「${style.name}」吗？既有作品的风格快照不会受影响。`)) return
                try {
                  await deleteComicStyle(style.id)
                  await refreshStyles()
                  if (styleSelection.styleId === style.id) {
                    setStyleSelection({ mode: 'builtin', styleId: DEFAULT_COMIC_STYLE_ID })
                  }
                  onToast('风格已删除', 'success')
                } catch (cause) {
                  onToast(cause instanceof Error ? cause.message : '删除失败', 'warning')
                }
              }}
              onEditSaved={(style) => {
                setEditingStyle(style)
                setStyleSelection({
                  mode: 'custom',
                  description: style.description,
                  colors: style.colors,
                  lines: style.lines,
                  characterProportion: style.characterProportion,
                  forbidden: style.forbidden,
                  positivePrompt: style.prompts.positive,
                  negativePrompt: style.prompts.negative,
                  characterNote: style.prompts.character,
                  compositionNote: style.prompts.composition,
                  copywritingNote: style.prompts.copywriting,
                  referenceAssetIds: style.referenceAssetIds ?? [],
                })
                onToast(`正在编辑「${style.name}」，切换到「自定义」标签即可修改保存`, 'info')
              }}
              onOpenImport={() => setShowImportModal(true)}
              customEditorSlot={(
                <CustomStyleEditor
                  selection={styleSelection}
                  onChange={setStyleSelection}
                  editingStyle={editingStyle}
                  onCancelEdit={() => setEditingStyle(null)}
                  onSavedStyle={async (saved) => {
                    setEditingStyle(null)
                    await refreshStyles()
                    setStyleSelection({ mode: 'saved', styleId: saved.id })
                  }}
                  textBackendId={decodePick(textPick)?.groupId}
                  textModel={decodePick(textPick)?.model}
                  visionBackendId={decodePick(visionPick)?.groupId}
                  visionModel={decodePick(visionPick)?.model}
                  onToast={onToast}
                />
              )}
            />

            {/* 数量、比例与折叠的高级设置 */}
            <section className="pa-comic__card" aria-label="生成参数">
              <div className="pa-comic__option-row">
                <div className="pa-comic__option-label">
                  <span>图片数量</span>
                  {engine === 'storydiffusion' && <span className="pa-comic__muted">StoryDiffusion 需至少 3 张</span>}
                </div>
                <div className="pa-comic__pills" role="group" aria-label="选择图片数量">
                  {PAGE_COUNT_PRESETS.map((preset) => {
                    const disabled = engine === 'storydiffusion' && typeof preset === 'number' && preset < 3
                    return (
                      <button
                        key={String(preset)}
                        type="button"
                        className="pa-comic__pill"
                        disabled={disabled}
                        title={disabled ? 'StoryDiffusion 至少需要 3 张连续分镜；单张请切换在线 API 或 ComfyUI' : undefined}
                        data-active={pageCount === preset}
                        onClick={() => { setPageCount(preset); setCustomCountInput('') }}
                      >
                        {preset === 'auto' ? '自动' : `${preset} 张`}
                      </button>
                    )
                  })}
                  <input
                    type="number"
                    min={engine === 'storydiffusion' ? 3 : 1}
                    max={20}
                    className="pa-comic__input"
                    style={{ width: 86, minHeight: 38 }}
                    aria-label="自定义张数 1 到 20"
                    value={customCountInput}
                    placeholder="自定义"
                    onChange={(e) => {
                      setCustomCountInput(e.target.value)
                      const n = Number(e.target.value)
                      if (Number.isInteger(n) && n >= 1 && n <= 20) setPageCount(n)
                    }}
                  />
                </div>
              </div>

              <div className="pa-comic__option-row">
                <div className="pa-comic__option-label"><span>画面比例</span></div>
                <div className="pa-comic__pills" role="group" aria-label="选择画面比例">
                  {ASPECT_RATIOS.map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      className="pa-comic__pill"
                      data-active={aspectRatio === ratio}
                      onClick={() => setAspectRatio(ratio)}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>
              </div>

              {/* 模型选择（参考童话书：文字模型与生图模型直接可选，统一列出在线 API、本机 ComfyUI 与 StoryDiffusion） */}
              <div className="pa-comic__option-row" aria-label="模型配置">
                <div className="pa-comic__option-label">
                  <span>文字与生图模型</span>
                  <button
                    type="button"
                    className="pa-link-button"
                    style={{ fontSize: 12 }}
                    onClick={onOpenSettings}
                  >
                    管理模型配置
                  </button>
                </div>
                <div className="pa-comic__field-grid">
                  <div className="pa-comic__field" role="group" aria-label="文字模型">
                    <span>文字模型</span>
                    <GroupedModelPicker
                      groups={textGroups}
                      value={textPick}
                      onChange={handleSelectTextPick}
                      placeholder="选择文字模型"
                      emptyHint="尚未配置文字模型"
                      onAdd={onOpenSettings}
                    />
                  </div>
                  <div className="pa-comic__field" role="group" aria-label="生图模型">
                    <span>生图模型</span>
                    <GroupedModelPicker
                      groups={imageGroups}
                      value={imagePick}
                      onChange={handleSelectImagePick}
                      placeholder="选择生图模型（在线 / ComfyUI / StoryDiffusion）"
                      emptyHint="尚未配置图片模型"
                      onAdd={onOpenSettings}
                    />
                  </div>
                </div>
                {missingKeyWarning && (
                  <div className="pa-comic__alert" data-tone="danger" role="alert">
                    <span>{missingKeyWarning}</span>
                  </div>
                )}
                {capabilities?.note && (
                  <span className="pa-comic__muted">{capabilities.note}</span>
                )}
              </div>

              {/* 更多设置（默认折叠，隐藏复杂参数） */}
              <button
                type="button"
                className="pa-comic__advanced-toggle"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((v) => !v)}
              >
                <span>更多设置（视觉模型、改编方式、固定角色、排版）</span>
                {advancedOpen ? <CaretUp size={16} aria-hidden="true" /> : <CaretDown size={16} aria-hidden="true" />}
              </button>

              {advancedOpen && (
                <div className="pa-comic__advanced-body">
                  <div className="pa-comic__field-grid">
                    <div className="pa-comic__field pa-comic__field--full" role="group" aria-label="视觉模型">
                      <span>视觉模型（纯图 / 图文理解，留空默认跟随文字模型）</span>
                      <GroupedModelPicker
                        groups={textGroups}
                        value={visionPick}
                        onChange={handleSelectVisionPick}
                        placeholder="跟随文字模型 / 自动"
                        emptyHint="尚未配置支持视觉的模型"
                        onAdd={onOpenSettings}
                      />
                    </div>

                    {engine === 'comfyui' && workflows.length > 0 && (
                      <label className="pa-comic__field pa-comic__field--full">
                        <span>ComfyUI 工作流映射（留空使用内置预设）</span>
                        <select className="pa-comic__select" value={workflowId ?? ''} onChange={(e) => setWorkflowId(e.target.value || null)}>
                          <option value="">内置默认 ComfyUI 工作流</option>
                          {workflows.map((wf) => (
                            <option key={wf.id} value={wf.id}>{wf.name}（{wf.verified ? '已核验' : '未核验'}）</option>
                          ))}
                        </select>
                      </label>
                    )}

                    <label className="pa-comic__field">
                      <span>内容改编方式</span>
                      <select className="pa-comic__select" value={rewriteMode} onChange={(e) => setRewriteMode(e.target.value as ComicRewriteMode)}>
                        <option value="auto">智能改编（推荐）</option>
                        <option value="faithful">忠实原文（保留事实与金额）</option>
                        <option value="viral">爆款改写（强化钩子不造假）</option>
                      </select>
                    </label>

                    <label className="pa-comic__field">
                      <span>输出平台</span>
                      <select className="pa-comic__select" value={platform} onChange={(e) => setPlatform(e.target.value as ComicPublishPlatform)}>
                        <option value="xiaohongshu">小红书</option>
                        <option value="wechat">微信公众号</option>
                        <option value="zhihu">知乎</option>
                        <option value="toutiao">今日头条</option>
                        <option value="other">通用平台</option>
                      </select>
                    </label>

                    <label className="pa-comic__field">
                      <span>中文对白排版</span>
                      <select className="pa-comic__select" value={dialogue ? textPlacement : 'none'} onChange={(e) => { const v = e.target.value as ComicTextPlacement; setDialogue(v !== 'none'); setTextPlacement(v) }}>
                        <option value="bottom">图下旁白（推荐，不遮脸）</option>
                        <option value="bubble">对白气泡 + 底部旁白</option>
                        <option value="top">顶部标题条</option>
                        <option value="none">不添加中文文字</option>
                      </select>
                    </label>

                    <label className="pa-comic__field">
                      <span>角色模式</span>
                      <select className="pa-comic__select" value={characterMode} onChange={(e) => setCharacterMode(e.target.value as ComicCharacterMode)}>
                        <option value="auto">自动角色（依本次故事决定）</option>
                        <option value="fixed">固定角色（从角色库选取）</option>
                      </select>
                    </label>

                    {characterMode === 'fixed' && (
                      <div className="pa-comic__field pa-comic__field--full">
                        <span>选择固定角色（可在「引擎与工作流 → 固定角色库」维护）</span>
                        {characters.length === 0 ? (
                          <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => setShowEngineModal(true)}>去添加固定角色</button>
                        ) : (
                          <div className="pa-comic__pills">
                            {characters.map((c) => {
                              const active = fixedCharacterIds.includes(c.id)
                              return (
                                <button
                                  key={c.id}
                                  type="button"
                                  className="pa-comic__pill"
                                  data-active={active}
                                  onClick={() => setFixedCharacterIds((prev) => active ? prev.filter((id) => id !== c.id) : [...prev, c.id])}
                                >
                                  {c.name}
                                </button>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    <label className="pa-comic__field pa-comic__field--full">
                      <span>额外要求（优先级高于默认文案风格）</span>
                      <input type="text" className="pa-comic__input" value={extraRequirement} onChange={(e) => setExtraRequirement(e.target.value)} placeholder="例如：最后一张做反转彩蛋、保留原文中 3800 元这个数字" />
                    </label>

                    <label className="pa-comic__field" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <input type="checkbox" checked={generateCopywriting} onChange={(e) => setGenerateCopywriting(e.target.checked)} />
                      <span>同时生成发布文案与话题</span>
                    </label>
                    <label className="pa-comic__field" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <input type="checkbox" checked={previewStoryboardOnly} onChange={(e) => setPreviewStoryboardOnly(e.target.checked)} />
                      <span>先预览分镜，确认后再绘制</span>
                    </label>
                  </div>
                </div>
              )}

              <button
                type="button"
                className="pa-comic__btn pa-comic__btn--primary pa-comic__cta"
                disabled={!hasValidInput || submitting || !hostConnected}
                onClick={() => void handleGenerate()}
              >
                <Sparkle size={18} weight="fill" aria-hidden="true" />
                {submitting ? '正在提交漫画任务…' : previewStoryboardOnly ? '生成分镜预览' : '一键生成漫画'}
              </button>
            </section>
          </div>

          {/* 右栏：生成结果与编辑 */}
          <div className="pa-comic__col">
            <ComicPreview
              project={project}
              onProjectChange={(next) => {
                setProject(next)
                setHistoryList((prev) => prev.map((p) => (p.id === next.id ? next : p)))
              }}
              onEditPanel={setEditingPanel}
              onToast={onToast}
            />
          </div>
        </div>
      </div>

      {/* 风格导入/模板弹窗 */}
      {showImportModal && (
        <StyleImportModal
          onClose={() => setShowImportModal(false)}
          onImported={async (style) => {
            await refreshStyles()
            setStyleSelection({ mode: 'saved', styleId: style.id })
          }}
          onToast={onToast}
        />
      )}

      {/* 单张分镜编辑器 */}
      {project && editingPanel && (
        <ComicEditor
          project={project}
          panel={editingPanel}
          onClose={() => setEditingPanel(null)}
          onUpdated={(next) => {
            setProject(next)
            const refreshed = next.panels.find((p) => p.panelIndex === editingPanel.panelIndex) ?? null
            setEditingPanel(refreshed)
          }}
          onToast={onToast}
        />
      )}

      {/* 引擎与工作流设置弹窗 */}
      {showEngineModal && (
        <ComicEngineSettings
          engine={engine}
          onEngineChange={handleEngineSwitch}
          selectedWorkflowId={workflowId}
          onWorkflowSelect={setWorkflowId}
          onOpenGlobalSettings={onOpenSettings}
          onClose={() => { setShowEngineModal(false); void refreshMeta() }}
          onToast={onToast}
        />
      )}

      {/* 我的作品历史弹窗 */}
      {showHistory && (
        <div className="pa-comic__modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setShowHistory(false) }}>
          <div className="pa-comic__modal" role="dialog" aria-modal="true" aria-labelledby="pa-comic-history-title">
            <div className="pa-comic__modal-head">
              <h3 id="pa-comic-history-title">我的漫画作品（{historyList.length}）</h3>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  ref={importProjectInputRef}
                  type="file"
                  accept=".json"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (!f) return
                    try {
                      const json = JSON.parse(await f.text())
                      const imported = await importComicProjectJson(json)
                      setProject(imported)
                      setHistoryList((prev) => [imported, ...prev])
                      setShowHistory(false)
                      onToast(`已导入项目「${imported.title}」`, 'success')
                    } catch (cause) {
                      onToast(cause instanceof Error ? cause.message : '导入项目 JSON 失败', 'warning')
                    }
                  }}
                />
                <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => importProjectInputRef.current?.click()}>
                  <UploadSimple size={14} aria-hidden="true" />导入 project.json
                </button>
                <button type="button" className="pa-comic__btn pa-comic__btn--sm" aria-label="关闭" onClick={() => setShowHistory(false)}>
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="pa-comic__modal-body">
              {historyList.length === 0 ? (
                <div className="pa-comic__empty"><p>还没有手绘漫画作品记录。</p></div>
              ) : (
                historyList.map((item) => {
                  const thumb = item.panels.find((p) => p.composedAssetId || p.rawAssetId)
                  const thumbId = thumb?.composedAssetId ?? thumb?.rawAssetId
                  return (
                    <div
                      key={item.id}
                      style={{
                        display: 'grid', gridTemplateColumns: '64px minmax(0,1fr) auto', gap: 12, alignItems: 'center',
                        padding: 10, borderRadius: 10, background: 'var(--pa-bg-soft)', border: '1px solid var(--pa-border-soft)',
                      }}
                    >
                      {thumbId ? (
                        <img className="pa-comic__block-thumb" src={assetUrl(thumbId)} alt={item.title} />
                      ) : (
                        <div className="pa-comic__block-thumb" />
                      )}
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ display: 'block', fontSize: 14, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.title || '未命名漫画'}
                        </strong>
                        <span className="pa-comic__muted">
                          {item.styleSnapshot?.name || '手绘'} · {item.panels.length} 张 · {item.status} · {formatLocalTime(item.updatedAt)}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => { setProject(item); setShowHistory(false) }}>
                          打开
                        </button>
                        <button
                          type="button"
                          className="pa-comic__btn pa-comic__btn--sm pa-comic__btn--danger"
                          aria-label="删除作品"
                          onClick={async () => {
                            if (!window.confirm(`确定删除作品「${item.title}」吗？仅清理未被其他作品使用的图片。`)) return
                            await deleteComicProject(item.id)
                            setHistoryList((prev) => prev.filter((p) => p.id !== item.id))
                            if (project?.id === item.id) setProject(null)
                            onToast('作品已删除', 'success')
                          }}
                        >
                          <Trash size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* 批量 TXT 故事排队弹窗（P2） */}
      {showBatchModal && (
        <div className="pa-comic__modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setShowBatchModal(false) }}>
          <div className="pa-comic__modal" role="dialog" aria-modal="true" aria-labelledby="pa-comic-batch-title">
            <div className="pa-comic__modal-head">
              <h3 id="pa-comic-batch-title">批量 TXT 故事排队生成</h3>
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" aria-label="关闭" onClick={() => setShowBatchModal(false)}>
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="pa-comic__modal-body">
              <p className="pa-comic__muted" style={{ margin: 0 }}>
                使用当前已选画风、张数与引擎批量排队生成多个漫画故事。不同故事之间请用 <code>---</code> 单独一行分隔（最多 20 个）。
              </p>
              <textarea
                className="pa-comic__input"
                rows={10}
                value={batchText}
                onChange={(e) => setBatchText(e.target.value)}
                placeholder={'故事一内容……\n---\n故事二内容……'}
              />
            </div>
            <div className="pa-comic__modal-foot">
              <button type="button" className="pa-comic__btn" onClick={() => setShowBatchModal(false)}>取消</button>
              <button type="button" className="pa-comic__btn pa-comic__btn--primary" onClick={() => void handleBatchSubmit()}>加入生成队列</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
