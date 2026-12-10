import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, statfsSync } from 'node:fs'
import { freemem, totalmem } from 'node:os'
import type {
  BackendCapabilities,
  ComicAspectRatio,
  ComicCharacter,
  ComicDialogue,
  ComicEngineKind,
  ComicEnqueueRequest,
  ComicErrorCode,
  ComicExportOptions,
  ComicExportResult,
  ComicPanelRecord,
  ComicProjectRecord,
  ComicProjectSettings,
  ComicStoryboard,
  ComicTextPlacement,
} from '../../shared/comic/types'
import {
  buildStoryDiffusionAnchorPlan,
  evaluateBackendCapabilities,
  MAX_SINGLE_IMAGE_BYTES,
  resolveAspectDimensions,
  validateComicEnqueueRequest,
} from '../../shared/comic/validation'
import { validateComfyApiWorkflow } from '../imagegen/ComfyUIProvider'
import testBackendConnection from '../imagegen/connectionTest'
import type { ImageGenService } from '../imagegen/ImageGenService'
import type { WechatPublishService } from '../publish/WechatPublishService'
import { QueueTaskError, type GenerationQueue, type QueueExecutionContext } from '../queue/GenerationQueue'
import { SerialGate } from '../queue/SerialGate'
import type { AssetRepository } from '../storage/assetRepository'
import type { ComicRepository } from '../storage/comicRepository'
import type { ComicStyleRepository } from '../storage/comicStyleRepository'
import type { StoragePaths } from '../storage/paths'
import type { SettingsRepository } from '../storage/SettingsRepository'
import type { TaskRecord, TaskRepository } from '../storage/taskRepository'
import type { LlmService } from '../textgen/types'
import { composePanelChineseText } from './ComicCompositor'
import { ComicExporter, validateImportedProjectJson } from './ComicExporter'
import { composePanelImagePrompts } from './ComicPromptBuilder'
import { generateValidatedStoryboard, resolveTextBackend, runVisionUnderstanding } from './ComicStoryboard'
import { ComfyComicProvider } from './ComfyComicProvider'
import { OnlineComicProvider } from './OnlineComicProvider'
import { StoryDiffusionProvider } from './StoryDiffusionProvider'
import { analyzeComicStyle, type StyleAnalyzeInput } from './StyleAnalyzer'
import { StyleService } from './StyleService'
import { detectImageMimeFromMagic } from './StyleValidator'
import { ComicError, type ComicImageProvider } from './types'

export interface ComicGenServiceDeps {
  comics: ComicRepository
  comicStyles: ComicStyleRepository
  assets: AssetRepository
  settings: SettingsRepository
  tasks: TaskRepository
  queue: GenerationQueue
  paths: StoragePaths
  buildImageGen: () => ImageGenService
  wechat: WechatPublishService
  llm?: LlmService
  /** 仅用于集成测试注入受控 Provider，生产代码永远使用真实 Provider。 */
  providerFactory?: (engine: ComicEngineKind, settings: ComicProjectSettings) => ComicImageProvider | null
}

interface ComicTaskPayload {
  mode: 'comic-generate' | 'comic-regenerate'
  projectId: string
  projectVersion: number
  manualImageNotes?: string
  panelIndices?: number[]
  skipPlanning?: boolean
}

export class ComicGenService {
  readonly styleService: StyleService
  readonly exporter: ComicExporter
  private readonly localGpuGate = new SerialGate()

  constructor(private readonly deps: ComicGenServiceDeps) {
    this.styleService = new StyleService(deps.comicStyles, deps.assets)
    this.exporter = new ComicExporter(deps.assets, deps.paths)
  }

  /** 校验并上传单张素材/参考图（文件头魔数校验、20MB 上限、防像素炸弹）。 */
  uploadSourceImage(input: { name: string; bytes: Buffer; declaredMime?: string; purpose?: string }) {
    if (!input.bytes || input.bytes.length === 0) {
      throw new ComicError('PLAN_INVALID', '上传的图片为空', 400)
    }
    if (input.bytes.length > MAX_SINGLE_IMAGE_BYTES) {
      throw new ComicError('PLAN_INVALID', '单张图片不得超过 20MB', 413)
    }
    const detectedMime = detectImageMimeFromMagic(input.bytes)
    if (!detectedMime) {
      throw new ComicError('PLAN_INVALID', '仅支持真实的 PNG、JPEG 或 WebP 图片（文件头校验未通过）', 400)
    }
    const dims = readImageDimensions(input.bytes, detectedMime)
    if (dims) {
      if (Math.max(dims.width, dims.height) > 8192 || dims.width * dims.height > 36_000_000) {
        throw new ComicError('PLAN_INVALID', '图片分辨率超过安全上限（单边 8192px / 总像素 3600万）', 413)
      }
    }
    const asset = this.deps.assets.save({
      kind: 'image',
      name: (input.name || `comic-src-${Date.now()}`).slice(0, 120),
      mimeType: detectedMime,
      data: input.bytes,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      tags: ['comic-studio', input.purpose ? `purpose:${input.purpose}` : 'purpose:content'],
    })
    return {
      id: asset.id,
      name: asset.name,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      width: asset.width,
      height: asset.height,
    }
  }

  /** 探测当前配置的能力矩阵（供前端实时展示禁用项、缺模型引导与能力标签）。 */
  async getCapabilities(input?: {
    engine?: ComicEngineKind
    textBackendId?: string
    visionBackendId?: string
    imageBackendId?: string
    workflowId?: string | null
  }): Promise<{ capabilities: BackendCapabilities; recommendedEngine: ComicEngineKind; storyDiffusion: ReturnType<SettingsRepository['getStoryDiffusionSummary']> }> {
    const backends = this.deps.settings.listBackends()
    const textResolved = resolveTextBackend(this.deps, input?.textBackendId)
    const visionResolved =
      resolveTextBackend(this.deps, input?.visionBackendId) ??
      (textResolved?.supportsVision ? textResolved : null)

    const hasOnlineImage = backends.some((b) => b.kind === 'llm-image') || Boolean(this.deps.settings.getLlmImageConfig())
    const hasComfy = backends.some((b) => b.kind === 'comfyui') || Boolean(this.deps.settings.getComfyUiConfig())
    const engine: ComicEngineKind = input?.engine ?? (hasOnlineImage ? 'online' : hasComfy ? 'comfyui' : 'online')

    const imageBackend = input?.imageBackendId
      ? backends.find((b) => b.id === input.imageBackendId)
      : engine === 'comfyui'
        ? backends.find((b) => b.kind === 'comfyui') ?? (this.deps.settings.getComfyUiConfig() ? { kind: 'comfyui', comfyui: this.deps.settings.getComfyUiConfig()! } : null)
        : backends.find((b) => b.kind === 'llm-image') ?? (this.deps.settings.getLlmImageConfig() ? { kind: 'llm-image', llm: this.deps.settings.getLlmImageConfig()! } : null)

    const workflow = input?.workflowId ? this.deps.comics.getWorkflow(input.workflowId) : null
    const sdSummary = this.deps.settings.getStoryDiffusionSummary()

    let sdReady = false
    if (engine === 'storydiffusion') {
      const sdCfg = this.deps.settings.getStoryDiffusionConfig()
      try {
        const probe = await new StoryDiffusionProvider(sdCfg).checkHealth(AbortSignal.timeout(2500))
        sdReady = Boolean(probe.ok && probe.ready)
      } catch {
        sdReady = false
      }
    }

    const capabilities = evaluateBackendCapabilities({
      engine,
      hasTextBackend: Boolean(textResolved),
      hasVisionBackend: Boolean(visionResolved?.supportsVision),
      imageBackend,
      workflow,
      storyDiffusionReady: sdReady,
      storyDiffusionMode: sdSummary.mode,
    })

    return {
      capabilities,
      recommendedEngine: hasOnlineImage ? 'online' : hasComfy ? 'comfyui' : 'online',
      storyDiffusion: sdSummary,
    }
  }

  /** 校验并入队一个新的手绘漫画生成任务（幂等防双击，持久化项目、风格快照和任务）。 */
  async enqueue(req: ComicEnqueueRequest): Promise<{ project: ComicProjectRecord; task: TaskRecord }> {
    const idempotencyKey = req.idempotencyKey?.trim() || `comic-${randomUUID()}`
    const existingTask = this.deps.tasks.getByClientRequestId(idempotencyKey)
    if (existingTask) {
      const projectId = String(existingTask.input.projectId ?? '')
      const existingProject = projectId ? this.deps.comics.getProject(projectId) : null
      if (existingProject) return { project: existingProject, task: existingTask }
    }

    const styleSnapshot = this.styleService.resolveStyleSnapshot(req.style)

    // 参数优先级：用户本次明确选择 > 风格默认 > 应用默认
    const effectivePageCount = req.pageCount ?? styleSnapshot.defaults.pageCount ?? 6
    const effectiveRatio = req.aspectRatio ?? styleSnapshot.defaults.aspectRatio ?? '3:4'
    const effectiveDialogue = req.dialogue ?? styleSnapshot.defaults.dialogue ?? true
    const effectivePlacement: ComicTextPlacement = effectiveDialogue
      ? (req.textPlacement ?? styleSnapshot.defaults.textPlacement ?? 'bottom')
      : 'none'
    const effectiveWorkflowId = req.workflowId !== undefined ? req.workflowId : (styleSnapshot.workflowId ?? null)
    const engine: ComicEngineKind = req.engine ?? (await this.getCapabilities()).recommendedEngine

    const { capabilities } = await this.getCapabilities({
      engine,
      textBackendId: req.textBackendId,
      visionBackendId: req.visionBackendId,
      imageBackendId: req.imageBackendId,
      workflowId: effectiveWorkflowId,
    })

    // 若为测试注入了 providerFactory，则放行对应引擎 textToImage 能力校验
    const effectiveCaps: BackendCapabilities = this.deps.providerFactory
      ? { ...capabilities, textToImage: true, ...(engine === 'storydiffusion' ? { sequenceConsistency: true } : {}) }
      : capabilities

    const validated = validateComicEnqueueRequest(
      {
        ...req,
        engine,
        pageCount: effectivePageCount,
        aspectRatio: effectiveRatio,
        workflowId: effectiveWorkflowId,
      },
      effectiveCaps,
    )
    if (!validated.ok) {
      throw new ComicError(validated.issue.code, validated.issue.message, 400)
    }

    // 记忆用户本次非敏感配置
    this.deps.settings.setComicPrefs({
      engine,
      textBackendId: req.textBackendId ?? '',
      textModel: req.textModel ?? '',
      visionBackendId: req.visionBackendId ?? '',
      visionModel: req.visionModel ?? '',
      imageBackendId: req.imageBackendId ?? '',
      imageModel: req.imageModel ?? '',
      workflowId: effectiveWorkflowId ?? '',
      aspectRatio: validated.aspectRatio,
      rewriteMode: req.rewriteMode ?? 'auto',
      textPlacement: effectivePlacement,
      platform: req.platform ?? 'xiaohongshu',
    })

    const settings: ComicProjectSettings = {
      pageCount: effectivePageCount,
      resolvedPageCount: validated.pageCount,
      aspectRatio: validated.aspectRatio,
      rewriteMode: req.rewriteMode ?? 'auto',
      dialogue: effectiveDialogue,
      textPlacement: effectivePlacement,
      generateCopywriting: req.generateCopywriting !== false,
      generateCover: req.generateCover !== false,
      characterMode: req.characterMode ?? 'auto',
      fixedCharacterIds: req.fixedCharacterIds ?? [],
      extraRequirement: req.extraRequirement?.trim() || '',
      platform: req.platform ?? 'xiaohongshu',
      previewStoryboardOnly: req.previewStoryboardOnly === true,
      textBackendId: req.textBackendId,
      textModel: req.textModel,
      visionBackendId: req.visionBackendId,
      visionModel: req.visionModel,
      imageBackendId: req.imageBackendId,
      imageModel: req.imageModel,
      engine,
      workflowId: effectiveWorkflowId,
      storyDiffusionEndpoint: engine === 'storydiffusion' ? this.deps.settings.getStoryDiffusionSummary().endpoint : undefined,
      seed: req.seed ?? null,
      steps: req.steps ?? null,
      cfg: req.cfg ?? null,
      denoise: req.denoise ?? null,
      capabilitySnapshot: effectiveCaps,
    }

    const firstText = validated.blocks.find((b) => b.type === 'text')?.text?.trim() ?? ''
    const initialTitle = firstText ? firstText.split('\n')[0].slice(0, 32) : `图片故事漫画（${validated.pageCount}张）`

    const project = this.deps.comics.createProject({
      title: initialTitle,
      sourceBlocks: validated.blocks,
      settings,
      styleSnapshot,
      status: 'queued',
      stage: 'analyzing',
      stageDetail: '任务已入队，准备分析素材',
    })

    const payload: ComicTaskPayload = {
      mode: 'comic-generate',
      projectId: project.id,
      projectVersion: project.version,
      manualImageNotes: req.manualImageNotes?.trim() || undefined,
    }

    const task = this.deps.tasks.enqueue({
      kind: 'comic',
      clientRequestId: idempotencyKey,
      modelId: [engine, req.imageModel || req.textModel].filter(Boolean).join(' · ') || engine,
      maxAttempts: 2,
      input: {
        projectId: project.id,
        title: initialTitle,
        styleName: styleSnapshot.name,
        pageCount: validated.pageCount,
        aspectRatio: validated.aspectRatio,
        engine,
        origin: {
          kind: 'comic',
          id: project.id,
          label: `手绘漫画 · ${initialTitle}`,
          state: { projectId: project.id },
        },
      },
      queuePayload: payload as unknown as Record<string, unknown>,
    })

    const linked = this.deps.comics.updateProject(project.id, { taskId: task.id })!
    this.deps.queue.notify()
    return { project: linked, task }
  }

  /** 在「先预览分镜」确认或修改分镜后，正式开始绘制所有分镜。 */
  startRenderingConfirmedStoryboard(projectId: string): { project: ComicProjectRecord; task: TaskRecord } {
    const project = this.deps.comics.getProject(projectId)
    if (!project) throw new ComicError('PLAN_INVALID', '漫画作品不存在', 404)
    if (!project.storyboard || project.panels.length === 0) {
      throw new ComicError('PLAN_INVALID', '当前作品尚未完成分镜策划', 400)
    }

    const updated = this.deps.comics.updateProject(project.id, {
      status: 'queued',
      stage: 'generating',
      stageDetail: '已确认分镜，排队开始绘制',
      errorCode: null,
      errorMessage: null,
    })!

    const payload: ComicTaskPayload = {
      mode: 'comic-generate',
      projectId: updated.id,
      projectVersion: updated.version,
      skipPlanning: true,
    }

    const task = this.deps.tasks.enqueue({
      kind: 'comic',
      clientRequestId: `comic-render-${updated.id}-v${updated.version}`,
      modelId: updated.settings.engine,
      maxAttempts: 2,
      input: {
        projectId: updated.id,
        title: updated.title,
        pageCount: updated.panels.length,
        engine: updated.settings.engine,
        origin: { kind: 'comic', id: updated.id, label: `手绘漫画 · ${updated.title}`, state: { projectId: updated.id } },
      },
      queuePayload: payload as unknown as Record<string, unknown>,
    })
    const linked = this.deps.comics.updateProject(updated.id, { taskId: task.id })!
    this.deps.queue.notify()
    return { project: linked, task }
  }

  /** 重绘指定分镜或整组（保留历史版本，失败不覆盖原图；StoryDiffusion 明确校验一致性重绘边界）。 */
  regenerate(input: {
    projectId: string
    scope: 'panel' | 'all'
    panelIndex?: number
    seed?: number
    promptOverride?: string
  }): { project: ComicProjectRecord; task: TaskRecord } {
    const project = this.deps.comics.getProject(input.projectId)
    if (!project) throw new ComicError('PLAN_INVALID', '漫画作品不存在', 404)
    if (!project.panels.length) throw new ComicError('PLAN_INVALID', '作品尚无分镜可重绘', 400)

    let panelIndices: number[]
    if (input.scope === 'panel') {
      if (!Number.isInteger(input.panelIndex) || !project.panels.some((p) => p.panelIndex === input.panelIndex)) {
        throw new ComicError('PLAN_INVALID', '未找到要重绘的分镜序号', 400)
      }
      if (input.promptOverride?.trim()) {
        this.deps.comics.updatePanel(project.id, input.panelIndex!, {
          imagePrompt: input.promptOverride.trim(),
        })
      }
      panelIndices = [input.panelIndex!]
    } else {
      panelIndices = project.panels.map((p) => p.panelIndex)
    }

    const updated = this.deps.comics.updateProject(project.id, {
      status: 'queued',
      stage: 'generating',
      stageDetail: input.scope === 'panel' ? `排队重绘第 ${panelIndices[0]} 张` : '排队整组重新绘制',
      errorCode: null,
      errorMessage: null,
      settings: input.seed !== undefined ? { ...project.settings, seed: input.seed } : project.settings,
    })!

    const payload: ComicTaskPayload = {
      mode: 'comic-regenerate',
      projectId: updated.id,
      projectVersion: updated.version,
      panelIndices,
    }

    const task = this.deps.tasks.enqueue({
      kind: 'comic',
      clientRequestId: `comic-regen-${updated.id}-${Date.now()}-${randomUUID().slice(0, 6)}`,
      modelId: updated.settings.engine,
      maxAttempts: 2,
      input: {
        projectId: updated.id,
        title: updated.title,
        scope: input.scope,
        panelIndices,
        engine: updated.settings.engine,
        origin: { kind: 'comic', id: updated.id, label: `重绘 · ${updated.title}`, state: { projectId: updated.id } },
      },
      queuePayload: payload as unknown as Record<string, unknown>,
    })

    const linked = this.deps.comics.updateProject(updated.id, { taskId: task.id })!
    this.deps.queue.notify()
    return { project: linked, task }
  }

  /** 修改中文对白/旁白/位置后重新排版，不重新请求生图模型，原图与排版图分开保存。 */
  async recomposePanel(input: {
    projectId: string
    panelIndex: number
    caption?: string
    dialogues?: ComicDialogue[]
    placement?: ComicTextPlacement
  }): Promise<{ panel: ComicPanelRecord; warning?: string }> {
    const project = this.deps.comics.getProject(input.projectId)
    if (!project) throw new ComicError('PLAN_INVALID', '作品不存在', 404)
    const panel = this.deps.comics.getPanel(input.projectId, input.panelIndex)
    if (!panel) throw new ComicError('PLAN_INVALID', '分镜不存在', 404)

    const nextCaption = input.caption !== undefined ? input.caption : panel.caption
    const nextDialogues = input.dialogues !== undefined ? input.dialogues : panel.dialogues
    const nextPlacement = input.placement ?? panel.textPlacement

    if (!panel.rawAssetId) {
      const saved = this.deps.comics.updatePanel(project.id, panel.panelIndex, {
        caption: nextCaption,
        dialogues: nextDialogues,
        textPlacement: nextPlacement,
      })!
      return { panel: saved }
    }

    const rawAsset = this.deps.assets.getById(panel.rawAssetId)
    if (!rawAsset || rawAsset.deletedAt) {
      throw new ComicError('PLAN_INVALID', '原始无字图片文件已丢失，无法重新排版', 404)
    }
    const rawBytes = readFileSync(this.deps.assets.resolveAbsolutePath(rawAsset))
    const dims = resolveAspectDimensions(project.settings.aspectRatio, project.settings.engine)
    const speakerNames = Object.fromEntries((project.storyboard?.characters ?? []).map((c) => [c.id, c.name]))

    const composed = await composePanelChineseText({
      rawImageBytes: rawBytes,
      rawMimeType: rawAsset.mimeType || 'image/png',
      width: rawAsset.width ?? dims.width,
      height: rawAsset.height ?? dims.height,
      caption: nextCaption,
      dialogues: nextDialogues,
      speakerNames,
      placement: nextPlacement,
    })

    let composedAssetId: string | null = null
    if (composed.renderedText) {
      const savedAsset = this.deps.assets.save({
        kind: 'image',
        name: `comic-${project.id.slice(0, 8)}-p${panel.panelIndex}-composed.png`,
        mimeType: composed.mimeType,
        data: composed.data,
        width: composed.width,
        height: composed.height,
        tags: ['comic-studio', 'comic-composed'],
      })
      composedAssetId = savedAsset.id
    }

    const updated = this.deps.comics.updatePanel(project.id, panel.panelIndex, {
      caption: nextCaption,
      dialogues: nextDialogues,
      textPlacement: nextPlacement,
      composedAssetId,
      preserveHistory: false,
    })!

    return { panel: updated, ...(composed.warning ? { warning: composed.warning } : {}) }
  }

  /** 执行队列中的 `kind='comic'` 任务（被 GenerationQueue 调用）。 */
  async executeTask(task: TaskRecord, context: QueueExecutionContext): Promise<Record<string, unknown>> {
    const payload = task.queuePayload as unknown as ComicTaskPayload | null
    if (!payload?.projectId) {
      throw new QueueTaskError('漫画任务缺少 projectId', 'PLAN_INVALID', false)
    }

    const startedAt = Date.now()
    const loadFresh = () => {
      const p = this.deps.comics.getProject(payload.projectId)
      if (!p) throw new QueueTaskError('作品已被删除，停止执行', 'CANCELLED', false)
      // 忽略取消或已被新任务替代的迟到执行
      if (p.taskId && p.taskId !== task.id) {
        throw new QueueTaskError('作品已有更新的生成任务，忽略过期任务', 'CANCELLED', false)
      }
      return p
    }

    const checkAbort = () => {
      if (context.signal.aborted) {
        throw new QueueTaskError('任务已取消', 'CANCELLED', false)
      }
    }

    try {
      let project = loadFresh()
      const settings = project.settings
      const dims = resolveAspectDimensions(settings.aspectRatio, settings.engine)

      this.deps.comics.updateProject(project.id, {
        status: 'running',
        stage: payload.mode === 'comic-regenerate' || payload.skipPlanning ? 'generating' : 'analyzing',
        stageDetail: payload.mode === 'comic-regenerate' ? '准备重绘分镜' : '正在分析素材内容…',
        errorCode: null,
        errorMessage: null,
      })

      let storyboard: ComicStoryboard | null = project.storyboard
      if (payload.mode === 'comic-generate' && !payload.skipPlanning) {
        // Stage 1: 视觉理解（仅存在内容图片时）
        checkAbort()
        context.updateProgress({ stage: 'analyzing', detail: '正在分析文字与图片素材…' })
        const vision = await runVisionUnderstanding(
          this.deps,
          {
            sourceBlocks: project.sourceBlocks,
            visionBackendId: settings.visionBackendId,
            visionModel: settings.visionModel,
            textBackendId: settings.textBackendId,
            textModel: settings.textModel,
            manualImageNotes: payload.manualImageNotes,
          },
          context.signal,
        )
        checkAbort()
        if (vision) {
          this.deps.comics.updateProject(project.id, { visionAnalysis: vision })
        }

        // Stage 2: 策划分镜 JSON + 严格 Schema 校验
        this.deps.comics.updateProject(project.id, {
          stage: 'planning',
          stageDetail: `正在策划 ${settings.resolvedPageCount} 张漫画分镜与中文文案…`,
        })
        context.updateProgress({ stage: 'planning', detail: `正在策划 ${settings.resolvedPageCount} 张漫画分镜…` })

        const fixedCharacters: ComicCharacter[] = (settings.fixedCharacterIds ?? [])
          .map((cid) => this.deps.comics.getCharacter(cid))
          .filter((c): c is NonNullable<typeof c> => Boolean(c))
          .map((c) => ({
            id: c.id,
            name: c.name,
            description: c.description,
            referenceAssetIds: c.referenceAssetIds,
          }))

        storyboard = await generateValidatedStoryboard(
          this.deps,
          {
            sourceBlocks: project.sourceBlocks,
            visionAnalysis: vision,
            style: project.styleSnapshot,
            fixedCharacters,
            pageCount: settings.resolvedPageCount,
            aspectRatio: settings.aspectRatio,
            rewriteMode: settings.rewriteMode,
            dialogue: settings.dialogue,
            generateCopywriting: settings.generateCopywriting,
            platform: settings.platform,
            extraRequirement: settings.extraRequirement,
            manualImageNotes: payload.manualImageNotes,
            textBackendId: settings.textBackendId,
            textModel: settings.textModel,
          },
          context.signal,
        )

        checkAbort()
        this.deps.comics.syncPanelsFromStoryboard(project.id, storyboard, settings.textPlacement)
        project = this.deps.comics.updateProject(project.id, {
          title: storyboard.title || project.title,
          description: storyboard.description,
          tags: storyboard.tags,
          storyboard,
          stage: settings.previewStoryboardOnly ? 'awaiting_confirm' : 'generating',
          status: settings.previewStoryboardOnly ? 'awaiting_confirm' : 'running',
          stageDetail: settings.previewStoryboardOnly
            ? '分镜已就绪，请核对修改后点击「开始绘制」'
            : `分镜完成，准备绘制 ${storyboard.pages.length} 张漫画`,
        })!

        if (settings.previewStoryboardOnly) {
          return {
            projectId: project.id,
            stage: 'awaiting_confirm',
            pageCount: storyboard.pages.length,
            elapsedMs: Date.now() - startedAt,
          }
        }
      }

      // Stage 3: 绘制分镜图片
      project = loadFresh()
      if (!storyboard) storyboard = project.storyboard
      if (!storyboard) throw new ComicError('PLAN_INVALID', '缺少有效分镜方案', 400)

      const targetIndices = payload.panelIndices?.length
        ? payload.panelIndices
        : project.panels.map((p) => p.panelIndex)
      const targetPanels = project.panels.filter((p) => targetIndices.includes(p.panelIndex))
      if (targetPanels.length === 0) throw new ComicError('PLAN_INVALID', '没有需要绘制的分镜', 400)

      const provider = this.buildProvider(settings)
      const speakerNames = Object.fromEntries(storyboard.characters.map((c) => [c.id, c.name]))
      const styleRefUrls = this.collectAssetDataUrls([
        ...project.sourceBlocks.filter((b) => b.type === 'image' && b.purpose === 'style' && b.assetId).map((b) => b.assetId!),
        ...(project.styleSnapshot.referenceAssetIds ?? []),
      ]).slice(0, 2)
      const charRefUrls = this.collectAssetDataUrls([
        ...project.sourceBlocks.filter((b) => b.type === 'image' && b.purpose === 'character' && b.assetId).map((b) => b.assetId!),
        ...storyboard.characters.flatMap((c) => c.referenceAssetIds),
      ]).slice(0, 2)

      const isRegenSingle = payload.mode === 'comic-regenerate' && targetPanels.length === 1
      let completedCount = 0
      const savedAssetIds: string[] = []

      if (settings.engine === 'storydiffusion') {
        const sdCfg = this.deps.settings.getStoryDiffusionConfig()
        const anchorCheck = buildStoryDiffusionAnchorPlan(storyboard.characters, storyboard.pages, sdCfg.mode)
        if (!anchorCheck.ok) {
          throw new ComicError(anchorCheck.issue.code, anchorCheck.issue.message, 400, false)
        }
        const seed = settings.seed ?? Math.floor(Math.random() * 0x7fffffff)
        const sdProvider = provider as StoryDiffusionProvider

        if (isRegenSingle) {
          const panel = targetPanels[0]
          const prompts = composePanelImagePrompts({
            page: {
              index: panel.panelIndex,
              scene: panel.scene,
              caption: panel.caption,
              dialogues: panel.dialogues,
              imagePrompt: panel.imagePrompt,
              negativePrompt: panel.negativePrompt,
              characterIds: panel.characterIds,
            },
            characters: storyboard.characters,
            style: project.styleSnapshot,
            aspectRatio: settings.aspectRatio,
          })
          this.deps.comics.updateProject(project.id, {
            stage: 'generating',
            stageDetail: `正在通过 StoryDiffusion 一致性重绘第 ${panel.panelIndex} 张…`,
          })
          const result = await this.localGpuGate.run(
            () => sdProvider.regeneratePanel(
              {
                jobId: `${project.id}-regen-${panel.panelIndex}`,
                panelIndex: panel.panelIndex,
                seed: panel.seed ?? seed,
                width: dims.width,
                height: dims.height,
                prompt: prompts.positive,
                negativePrompt: prompts.negative,
                stylePrompt: project.styleSnapshot.prompts.positive,
                anchorPlan: anchorCheck.plan,
              },
              context.signal,
            ),
            context.signal,
          )
          const assetId = await this.saveAndComposePanel(project, panel, result.data, result.mimeType, result.seed, dims, speakerNames)
          savedAssetIds.push(assetId)
          completedCount = 1
        } else {
          this.deps.comics.updateProject(project.id, {
            stage: 'generating',
            stageDetail: `StoryDiffusion 正在批量绘制 ${storyboard.pages.length} 张连续漫画…`,
          })
          const results = await this.localGpuGate.run(
            () => provider.generateBatch!(
              {
                jobId: `${project.id}-${task.id.slice(0, 8)}`,
                projectId: project.id,
                width: dims.width,
                height: dims.height,
                seed,
                style: project.styleSnapshot,
                characters: storyboard!.characters,
                pages: storyboard!.pages,
                anchorPlan: anchorCheck.plan,
                onStage: (detail) => {
                  this.deps.comics.updateProject(project.id, { stageDetail: `StoryDiffusion：${detail}` })
                  context.updateProgress({ stage: 'generating', detail })
                },
              },
              context.signal,
            ),
            context.signal,
          )
          checkAbort()
          this.deps.comics.updateProject(project.id, { stage: 'composing', stageDetail: '正在进行中文排版合成…' })
          for (const res of results) {
            const panel = this.deps.comics.getPanel(project.id, res.panelIndex)
            if (!panel) continue
            const assetId = await this.saveAndComposePanel(project, panel, res.data, res.mimeType, res.seed, dims, speakerNames)
            savedAssetIds.push(assetId)
            completedCount += 1
            context.updateProgress({
              stage: 'composing',
              progress: { completed: completedCount, total: results.length, paused: false },
              images: savedAssetIds.map((id) => ({ id })),
            })
          }
        }
      } else {
        // 在线 API 或 ComfyUI：逐张生成，每张完成后立刻落盘并可实时预览，失败保留已成功的分镜。
        let firstPanelAnchorDataUrl: string | undefined = charRefUrls[0]
        for (let i = 0; i < targetPanels.length; i++) {
          checkAbort()
          const panel = targetPanels[i]
          const stepLabel = `绘制第 ${i + 1}/${targetPanels.length} 张（分镜 #${panel.panelIndex}）`
          this.deps.comics.updateProject(project.id, { stage: 'generating', stageDetail: stepLabel })
          context.updateProgress({
            stage: 'generating',
            detail: stepLabel,
            progress: { completed: completedCount, total: targetPanels.length, paused: false },
            images: savedAssetIds.map((id) => ({ id })),
          })

          // 若重绘失败，不把原图清空，仅保留原图并记录错误
          if (!panel.rawAssetId) {
            this.deps.comics.updatePanel(project.id, panel.panelIndex, {
              status: 'generating',
              errorCode: null,
              errorMessage: null,
              attemptDelta: 1,
            })
          }

          const prompts = composePanelImagePrompts({
            page: {
              index: panel.panelIndex,
              scene: panel.scene,
              caption: panel.caption,
              dialogues: panel.dialogues,
              imagePrompt: panel.imagePrompt,
              negativePrompt: panel.negativePrompt,
              characterIds: panel.characterIds,
            },
            characters: storyboard.characters,
            style: project.styleSnapshot,
            aspectRatio: settings.aspectRatio,
          })

          const useRefs: string[] = []
          if (settings.capabilitySnapshot?.characterRef && firstPanelAnchorDataUrl) {
            useRefs.push(firstPanelAnchorDataUrl)
          }
          if (settings.capabilitySnapshot?.styleRef && styleRefUrls[0] && useRefs.length < 2) {
            useRefs.push(styleRefUrls[0])
          }

          const runOne = () => provider.generatePanel!(
            {
              projectId: project.id,
              panelIndex: panel.panelIndex,
              prompt: prompts.positive,
              negativePrompt: prompts.negative,
              width: dims.width,
              height: dims.height,
              seed: settings.seed ?? undefined,
              steps: settings.steps ?? undefined,
              cfg: settings.cfg ?? undefined,
              denoise: settings.denoise ?? undefined,
              referenceDataUrls: useRefs.length > 0 ? useRefs : undefined,
              styleRefDataUrl: styleRefUrls[0],
              characterRefDataUrl: firstPanelAnchorDataUrl,
            },
            context.signal,
          )

          try {
            const generated = settings.engine === 'comfyui'
              ? await this.localGpuGate.run(runOne, context.signal)
              : await runOne()

            checkAbort()
            this.deps.comics.updateProject(project.id, {
              stage: 'composing',
              stageDetail: `中文排版第 ${i + 1}/${targetPanels.length} 张…`,
            })

            const assetId = await this.saveAndComposePanel(
              project,
              panel,
              generated.data,
              generated.mimeType,
              generated.seed,
              dims,
              speakerNames,
            )
            savedAssetIds.push(assetId)
            completedCount += 1

            // 若未指定固定角色参考图，且后端支持参考图，则复用第 1 张成功结果作为同组一致性参考
            if (!firstPanelAnchorDataUrl && settings.capabilitySnapshot?.characterRef) {
              firstPanelAnchorDataUrl = `data:${generated.mimeType};base64,${generated.data.toString('base64')}`
            }
          } catch (panelErr) {
            const comicErr = toComicError(panelErr)
            // 重绘失败时保留原图，不破坏既有 rawAssetId / composedAssetId！
            this.deps.comics.updatePanel(project.id, panel.panelIndex, {
              status: panel.rawAssetId ? 'completed' : 'failed',
              errorCode: comicErr.code,
              errorMessage: comicErr.message,
            })
            throw comicErr
          }
        }
      }

      if (savedAssetIds.length === 0) {
        throw new ComicError('PLAN_INVALID', '未能生成任何真实图片产物，已标记为失败', 502, false)
      }

      this.deps.comics.updateProject(project.id, {
        status: 'completed',
        stage: 'completed',
        stageDetail: `已完成全部 ${completedCount} 张漫画绘制与排版`,
        errorCode: null,
        errorMessage: null,
      })

      return {
        projectId: project.id,
        count: savedAssetIds.length,
        images: savedAssetIds.map((id) => ({ id })),
        elapsedMs: Date.now() - startedAt,
      }
    } catch (cause) {
      const comicErr = toComicError(cause)
      const current = this.deps.comics.getProject(payload.projectId)
      if (current && (!current.taskId || current.taskId === task.id)) {
        const isCancel = comicErr.code === 'CANCELLED' || context.signal.aborted
        this.deps.comics.updateProject(payload.projectId, {
          status: isCancel ? 'cancelled' : 'failed',
          stage: isCancel ? 'cancelled' : 'failed',
          stageDetail: isCancel ? '已取消（已完成分镜已保留）' : `在当前阶段失败：${comicErr.message}`,
          errorCode: comicErr.code,
          errorMessage: comicErr.message,
        })
      }
      throw new QueueTaskError(comicErr.message, comicErr.code, comicErr.retryable)
    }
  }

  /** 将无字原图与中文排版成品分开落盘保存，并同步更新 panel 记录（自动归档旧版本）。 */
  private async saveAndComposePanel(
    project: ComicProjectRecord,
    panel: ComicPanelRecord,
    rawData: Buffer,
    rawMime: string,
    seed: number | null,
    dims: { width: number; height: number },
    speakerNames: Record<string, string>,
  ): Promise<string> {
    const rawAsset = this.deps.assets.save({
      kind: 'image',
      name: `comic-${project.id.slice(0, 8)}-p${panel.panelIndex}-raw.png`,
      mimeType: rawMime || 'image/png',
      data: rawData,
      width: dims.width,
      height: dims.height,
      tags: ['comic-studio', 'comic-raw'],
    })

    const composed = await composePanelChineseText({
      rawImageBytes: rawData,
      rawMimeType: rawMime || 'image/png',
      width: dims.width,
      height: dims.height,
      caption: panel.caption,
      dialogues: panel.dialogues,
      speakerNames,
      placement: panel.textPlacement,
    })

    let composedAssetId: string | null = null
    if (composed.renderedText) {
      const composedAsset = this.deps.assets.save({
        kind: 'image',
        name: `comic-${project.id.slice(0, 8)}-p${panel.panelIndex}-final.png`,
        mimeType: composed.mimeType,
        data: composed.data,
        width: composed.width,
        height: composed.height,
        tags: ['comic-studio', 'comic-composed'],
      })
      composedAssetId = composedAsset.id
    }

    this.deps.comics.updatePanel(project.id, panel.panelIndex, {
      rawAssetId: rawAsset.id,
      composedAssetId,
      seed,
      status: 'completed',
      errorCode: null,
      errorMessage: null,
    })

    return composedAssetId ?? rawAsset.id
  }

  /** 对齐持久化任务状态与漫画项目状态（重启恢复 / 取消 / 暂停后调用）。 */
  reconcile(): void {
    const projects = this.deps.comics.listProjects(100, 0)
    for (const p of projects) {
      if (!p.taskId) continue
      if (!['queued', 'running', 'paused'].includes(p.status)) continue
      const task = this.deps.tasks.getById(p.taskId)
      if (!task) continue
      if (task.status === 'cancelled' && p.status !== 'cancelled') {
        this.deps.comics.updateProject(p.id, {
          status: 'cancelled',
          stage: 'cancelled',
          stageDetail: '任务已取消，已生成分镜已保留',
          errorCode: 'CANCELLED',
          errorMessage: task.errorMessage || '用户取消生成',
        })
      } else if (task.status === 'paused' && p.status !== 'paused') {
        this.deps.comics.updateProject(p.id, {
          status: 'paused',
          stageDetail: '已暂停（在安全边界等待恢复）',
        })
      } else if (task.status === 'queued' && p.status !== 'queued') {
        this.deps.comics.updateProject(p.id, {
          status: 'queued',
          stageDetail: '任务已恢复排队，等待执行',
        })
      } else if (task.status === 'failed' && p.status !== 'failed') {
        this.deps.comics.updateProject(p.id, {
          status: 'failed',
          stage: 'failed',
          stageDetail: task.errorMessage || '任务失败',
          errorCode: (task.errorCode as ComicErrorCode) || 'PLAN_INVALID',
          errorMessage: task.errorMessage || '生成失败',
        })
      }
    }
  }

  /** 测试所选引擎连接与工作流节点可用性（不触发收费生图）。 */
  async testEngine(input: {
    engine: ComicEngineKind
    backendId?: string
    workflowId?: string
    storyDiffusion?: { endpoint?: string; token?: string }
  }): Promise<{ ok: boolean; engine: ComicEngineKind; message: string; details?: Record<string, unknown> }> {
    if (input.engine === 'storydiffusion') {
      const saved = this.deps.settings.getStoryDiffusionConfig()
      const provider = new StoryDiffusionProvider({
        ...saved,
        endpoint: input.storyDiffusion?.endpoint?.trim() || saved.endpoint,
        token: input.storyDiffusion?.token || saved.token,
      })
      const health = await provider.checkHealth()
      const sysInfo = health.ok ? await provider.getSystemInfo() : null
      return {
        ok: health.ok && health.ready === true,
        engine: 'storydiffusion',
        message: health.message || (health.ok ? '连接成功' : '连接失败'),
        details: { health, system: sysInfo },
      }
    }

    if (input.engine === 'comfyui') {
      const backends = this.deps.settings.listBackendsWithSecrets()
      const backend = input.backendId
        ? backends.find((b) => b.id === input.backendId && b.kind === 'comfyui')
        : backends.find((b) => b.kind === 'comfyui')
      const cfg = backend?.comfyui ?? this.deps.settings.getComfyUiConfig()
      if (!cfg?.server) {
        return { ok: false, engine: 'comfyui', message: '尚未配置 ComfyUI 后端，请先在设置中心添加 ComfyUI 服务地址' }
      }
      const conn = await testBackendConnection({ kind: 'comfyui', comfyui: { server: cfg.server } })
      if (!conn.ok) return { ok: false, engine: 'comfyui', message: conn.message, details: { latencyMs: conn.latencyMs } }

      if (input.workflowId) {
        const wf = this.deps.comics.getWorkflow(input.workflowId)
        if (!wf) return { ok: false, engine: 'comfyui', message: '指定工作流不存在' }
        const provider = new ComfyComicProvider(cfg, wf)
        const inspected = await provider.inspectNodes(wf.workflow)
        if (inspected.ok) {
          this.deps.comics.saveWorkflow({ ...wf, verified: true })
        }
        return {
          ok: inspected.ok,
          engine: 'comfyui',
          message: inspected.message,
          details: { latencyMs: conn.latencyMs, missingNodes: inspected.missingNodes, totalNodes: inspected.totalNodes },
        }
      }
      return { ok: true, engine: 'comfyui', message: `${conn.message}（${conn.latencyMs ?? 0}ms）`, details: { latencyMs: conn.latencyMs } }
    }

    // online
    const backends = this.deps.settings.listBackendsWithSecrets()
    const backend = input.backendId
      ? backends.find((b) => b.id === input.backendId && b.kind === 'llm-image')
      : backends.find((b) => b.kind === 'llm-image')
    const cfg = backend?.llm ?? this.deps.settings.getLlmImageConfig()
    if (!cfg?.baseUrl) {
      return { ok: false, engine: 'online', message: '尚未配置在线图片 API 后端，请先在设置中心添加' }
    }
    const conn = await testBackendConnection({ kind: 'llm-image', llm: cfg })
    return { ok: conn.ok, engine: 'online', message: conn.message, details: { latencyMs: conn.latencyMs } }
  }

  /** 探测本机硬件/Python 环境（用于 StoryDiffusion 安装向导，严格使用 execFileSync 参数数组，禁止 shell 拼接）。 */
  inspectLocalEnvironment(): {
    platform: string
    totalRamBytes: number
    freeRamBytes: number
    diskFreeBytes: number | null
    gpu: { available: boolean; name: string | null; vramBytes: number | null; driver: string | null; tier: 'recommended' | 'experimental-16gb' | 'unsupported' }
    python: { available: boolean; version: string | null; executable: string | null }
  } {
    let diskFreeBytes: number | null = null
    try {
      const fsStat = statfsSync(this.deps.paths.root)
      diskFreeBytes = Number(fsStat.bavail) * Number(fsStat.bsize)
    } catch {
      diskFreeBytes = null
    }

    let gpuName: string | null = null
    let vramBytes: number | null = null
    let driver: string | null = null
    try {
      const out = execFileSync(
        'nvidia-smi',
        ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'],
        { encoding: 'utf8', timeout: 5000, windowsHide: true },
      ).trim()
      const firstLine = out.split(/\r?\n/)[0]
      if (firstLine) {
        const [name, memMiB, drv] = firstLine.split(',').map((s) => s.trim())
        gpuName = name || null
        const mib = Number(memMiB)
        vramBytes = Number.isFinite(mib) && mib > 0 ? Math.round(mib * 1024 * 1024) : null
        driver = drv || null
      }
    } catch {
      // 未安装 NVIDIA 驱动或无独立 NVIDIA 显卡
    }

    const vramGb = vramBytes ? vramBytes / (1024 ** 3) : 0
    const tier: 'recommended' | 'experimental-16gb' | 'unsupported' =
      vramGb >= 20 ? 'recommended' : vramGb >= 15 ? 'experimental-16gb' : 'unsupported'

    let pyVersion: string | null = null
    let pyExe: string | null = null
    for (const candidate of ['python', 'python3']) {
      try {
        const ver = execFileSync(candidate, ['--version'], { encoding: 'utf8', timeout: 4000, windowsHide: true }).trim()
        if (/python\s+\d/i.test(ver)) {
          pyVersion = ver
          pyExe = candidate
          break
        }
      } catch { /* try next */ }
    }

    return {
      platform: process.platform,
      totalRamBytes: totalmem(),
      freeRamBytes: freemem(),
      diskFreeBytes,
      gpu: { available: Boolean(gpuName), name: gpuName, vramBytes, driver, tier },
      python: { available: Boolean(pyVersion), version: pyVersion, executable: pyExe },
    }
  }

  /** 校验并保存 ComfyUI API 格式工作流 + 节点映射。 */
  saveComfyWorkflow(input: {
    id?: string
    name: string
    purpose: 'textToImage' | 'imageToImage' | 'styleRef' | 'characterRef' | 'multiRef'
    backendId?: string | null
    workflow: Record<string, unknown>
    mapping: Record<string, unknown>
    capabilities?: Array<'textToImage' | 'imageToImage' | 'styleRef' | 'characterRef' | 'multiRef'>
    enabled?: boolean
  }) {
    if (!input.name?.trim()) throw new ComicError('WORKFLOW_INVALID', '工作流名称不能为空', 400)
    const checked = validateComfyApiWorkflow(input.workflow)
    if (!checked.ok) throw new ComicError('WORKFLOW_INVALID', checked.message, 400)
    const mapping = input.mapping as {
      schemaVersion?: number
      inputs?: { positivePrompt?: { nodeId?: string; input?: string } }
      outputNodeIds?: string[]
    }
    if (!mapping?.inputs?.positivePrompt?.nodeId || !mapping.inputs.positivePrompt.input) {
      throw new ComicError('WORKFLOW_INVALID', '工作流映射缺少 positivePrompt 节点配置', 400)
    }
    if (!checked.nodes[mapping.inputs.positivePrompt.nodeId]) {
      throw new ComicError('WORKFLOW_INVALID', `映射的正向提示词节点 ${mapping.inputs.positivePrompt.nodeId} 在工作流中不存在`, 400)
    }
    const outputNodeIds = Array.isArray(mapping.outputNodeIds) ? mapping.outputNodeIds.filter((s) => typeof s === 'string' && s.trim()) : []
    const caps = Array.isArray(input.capabilities) && input.capabilities.length > 0 ? input.capabilities : [input.purpose]
    return this.deps.comics.saveWorkflow({
      id: input.id,
      name: input.name.trim(),
      purpose: input.purpose,
      backendId: input.backendId ?? null,
      workflow: input.workflow,
      mapping: {
        schemaVersion: 1,
        capabilities: caps,
        inputs: mapping.inputs as any,
        outputNodeIds,
      },
      capabilities: caps,
      enabled: input.enabled ?? false,
      verified: false,
    })
  }

  /** P2：将已完成的手绘漫画一键同步到微信公众号草稿箱（复用现有 WechatPublishService）。 */
  async syncWechatDraft(input: { projectId: string; author?: string; digest?: string }): Promise<{ mediaId: string; imageCount: number }> {
    const project = this.deps.comics.getProject(input.projectId)
    if (!project) throw new ComicError('PLAN_INVALID', '漫画作品不存在', 404)
    const readyPanels = project.panels
      .filter((p) => p.composedAssetId || p.rawAssetId)
      .sort((a, b) => a.panelIndex - b.panelIndex)
    if (readyPanels.length === 0) throw new ComicError('PLAN_INVALID', '作品尚无已生成的漫画图片，无法同步草稿', 400)

    const images: Array<{ dataUrl: string; caption: string }> = []
    for (const panel of readyPanels) {
      const assetId = panel.composedAssetId ?? panel.rawAssetId!
      const asset = this.deps.assets.getById(assetId)
      if (!asset || asset.deletedAt) continue
      const buf = readFileSync(this.deps.assets.resolveAbsolutePath(asset))
      images.push({
        dataUrl: `data:${asset.mimeType};base64,${buf.toString('base64')}`,
        caption: panel.caption || panel.scene || '',
      })
    }
    if (images.length === 0) throw new ComicError('PLAN_INVALID', '漫画图片文件不可读', 404)

    return this.deps.wechat.createDraft({
      title: project.title.slice(0, 64) || '手绘漫画',
      author: input.author,
      digest: input.digest || project.description.slice(0, 120),
      images,
      coverDataUrl: images[0].dataUrl,
    })
  }

  /** P2：批量 TXT 故事或批量换画风排队生成。 */
  async enqueueBatch(input: {
    items: Array<{ title?: string; text: string; styleId?: string }>
    baseRequest: Omit<ComicEnqueueRequest, 'sourceBlocks' | 'idempotencyKey'>
  }): Promise<Array<{ projectId: string; taskId: string; title: string }>> {
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new ComicError('PLAN_INVALID', '批量列表不能为空', 400)
    }
    if (input.items.length > 20) {
      throw new ComicError('PLAN_INVALID', '单次批量最多提交 20 个故事', 400)
    }
    const created: Array<{ projectId: string; taskId: string; title: string }> = []
    for (let i = 0; i < input.items.length; i++) {
      const item = input.items[i]
      if (!item?.text?.trim()) continue
      const res = await this.enqueue({
        ...input.baseRequest,
        idempotencyKey: `comic-batch-${Date.now()}-${i}-${randomUUID().slice(0, 6)}`,
        sourceBlocks: [{ id: `batch-${i + 1}`, type: 'text', order: 0, text: item.text.trim() }],
        style: item.styleId
          ? { ...input.baseRequest.style, mode: item.styleId.startsWith('builtin-') ? 'builtin' : 'saved', styleId: item.styleId }
          : input.baseRequest.style,
      })
      created.push({ projectId: res.project.id, taskId: res.task.id, title: item.title || res.project.title })
    }
    return created
  }

  /** 安全重新导入导出的 project.json 为新的草稿项目（不导入外部图片或凭证）。 */
  importProjectJson(raw: unknown): ComicProjectRecord {
    const validated = validateImportedProjectJson(raw)
    const defaultStyle = this.styleService.resolveStyleSnapshot({ mode: 'builtin' })
    const storyboard: ComicStoryboard = {
      title: validated.title,
      description: validated.description,
      tags: validated.tags,
      characters: [],
      pages: validated.panels.map((p) => ({
        index: p.panelIndex,
        scene: p.scene,
        caption: p.caption,
        dialogues: p.dialogues,
        imagePrompt: p.imagePrompt,
        negativePrompt: p.negativePrompt,
        characterIds: p.characterIds,
      })),
    }
    const project = this.deps.comics.createProject({
      title: validated.title,
      description: validated.description,
      tags: validated.tags,
      sourceBlocks: [{ id: 'imported-1', type: 'text', order: 0, text: validated.description || validated.title }],
      settings: {
        pageCount: validated.panels.length,
        resolvedPageCount: validated.panels.length,
        aspectRatio: '3:4',
        rewriteMode: 'auto',
        dialogue: true,
        textPlacement: 'bottom',
        generateCopywriting: true,
        generateCover: true,
        characterMode: 'auto',
        platform: 'xiaohongshu',
        engine: 'online',
      },
      styleSnapshot: defaultStyle,
      storyboard,
      status: 'awaiting_confirm',
      stage: 'awaiting_confirm',
      stageDetail: '已导入分镜项目，可编辑后点击开始绘制',
    })
    this.deps.comics.syncPanelsFromStoryboard(project.id, storyboard, 'bottom')
    return this.deps.comics.getProject(project.id)!
  }

  /** 导出 ZIP / 长图 / 四格图 / 小红书图集包。 */
  async exportProject(options: ComicExportOptions): Promise<ComicExportResult> {
    const project = this.deps.comics.getProject(options.projectId)
    if (!project) throw new ComicError('PLAN_INVALID', '漫画作品不存在', 404)
    return this.exporter.exportProject(project, options)
  }

  /** 删除作品并清理不再被其他项目引用的孤立漫画产物资产（不误删共享素材）。 */
  deleteProject(id: string): { deleted: boolean; cleanedAssets: number } {
    const { deleted, candidateAssetIds } = this.deps.comics.softDeleteProject(id)
    if (!deleted) return { deleted: false, cleanedAssets: 0 }
    let cleanedAssets = 0
    for (const assetId of candidateAssetIds) {
      if (this.deps.assets.hardDelete(assetId)) cleanedAssets += 1
    }
    return { deleted: true, cleanedAssets }
  }

  async analyzeStyle(input: StyleAnalyzeInput, signal?: AbortSignal) {
    return analyzeComicStyle(this.deps, input, signal)
  }

  private buildProvider(settings: ComicProjectSettings): ComicImageProvider {
    if (this.deps.providerFactory) {
      const injected = this.deps.providerFactory(settings.engine, settings)
      if (injected) return injected
    }
    if (settings.engine === 'storydiffusion') {
      return new StoryDiffusionProvider(this.deps.settings.getStoryDiffusionConfig())
    }
    if (settings.engine === 'comfyui') {
      const backends = this.deps.settings.listBackendsWithSecrets()
      const backend = settings.imageBackendId
        ? backends.find((b) => b.id === settings.imageBackendId && b.kind === 'comfyui')
        : backends.find((b) => b.kind === 'comfyui')
      const cfg = backend?.comfyui ?? this.deps.settings.getComfyUiConfig()
      if (!cfg?.server) {
        throw new ComicError('CONFIG_MISSING', '未配置 ComfyUI 服务地址，请先在设置中心添加 ComfyUI', 400, false)
      }
      const wf = settings.workflowId ? this.deps.comics.getWorkflow(settings.workflowId) : null
      return new ComfyComicProvider(cfg, wf)
    }
    return new OnlineComicProvider(this.deps.buildImageGen, settings.imageBackendId, settings.imageModel)
  }

  private collectAssetDataUrls(assetIds: string[]): string[] {
    const out: string[] = []
    const seen = new Set<string>()
    for (const id of assetIds) {
      if (!id || seen.has(id)) continue
      seen.add(id)
      const asset = this.deps.assets.getById(id)
      if (!asset || asset.deletedAt || asset.kind !== 'image' || asset.privateBookId) continue
      try {
        const buf = readFileSync(this.deps.assets.resolveAbsolutePath(asset))
        out.push(`data:${asset.mimeType};base64,${buf.toString('base64')}`)
      } catch { /* ignore */ }
    }
    return out
  }
}

function toComicError(cause: unknown): ComicError {
  if (cause instanceof ComicError) return cause
  const msg = cause instanceof Error ? cause.message : String(cause)
  if (/取消|aborted/i.test(msg)) return new ComicError('CANCELLED', '用户取消生成', 499, false)
  if (/out of memory|显存不足|cuda/i.test(msg)) return new ComicError('GPU_OOM', msg, 507, false)
  if (/401|403|鉴权|认证失败/i.test(msg)) return new ComicError('PROVIDER_AUTH', msg, 401, false)
  if (/429|rate.?limit|限流/i.test(msg)) return new ComicError('RATE_LIMIT', msg, 429, true)
  if (/timeout|超时/i.test(msg)) return new ComicError('PROVIDER_TIMEOUT', msg, 504, true)
  return new ComicError('PLAN_INVALID', msg, 500, false)
}

function readImageDimensions(bytes: Buffer, mime: 'image/png' | 'image/jpeg' | 'image/webp'): { width: number; height: number } | null {
  if (mime === 'image/png' && bytes.length >= 24) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  }
  if (mime === 'image/jpeg') {
    let pos = 2
    while (pos + 4 <= bytes.length) {
      if (bytes[pos++] !== 0xff) break
      while (bytes[pos] === 0xff) pos++
      const marker = bytes[pos++]
      if (marker === 0xda || marker === 0xd9) break
      const len = bytes.readUInt16BE(pos)
      if (len < 2 || pos + len > bytes.length) break
      if ([0xc0, 0xc1, 0xc2].includes(marker) && len >= 8) {
        return { width: bytes.readUInt16BE(pos + 5), height: bytes.readUInt16BE(pos + 3) }
      }
      pos += len
    }
  }
  if (mime === 'image/webp' && bytes.length >= 30) {
    const type = bytes.toString('ascii', 12, 16)
    if (type === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) }
    if (type === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
    }
    if (type === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
  }
  return null
}
