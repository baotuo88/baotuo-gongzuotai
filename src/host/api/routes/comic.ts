import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BUILTIN_COMIC_STYLES } from '../../../shared/comic/builtinStyles'
import type {
  ComicDialogue,
  ComicEngineKind,
  ComicEnqueueRequest,
  ComicExportOptions,
  ComicStoryboard,
  ComicTextPlacement,
} from '../../../shared/comic/types'
import { ComicError } from '../../comicgen/types'
import { VersionConflictError } from '../../storage/comicRepository'
import { error, json, type ApiDeps, type RegisterRoute } from './shared'

const BUILTIN_STYLE_SLUG_MAP = new Map<string, string>(
  BUILTIN_COMIC_STYLES.flatMap((style) => {
    const slug = style.id.replace(/^builtin-/, '')
    return [
      [style.id, slug],
      [slug, slug],
    ]
  }),
)

const STYLE_COVER_EXTS: ReadonlyArray<{ ext: string; mime: string }> = [
  { ext: '.png', mime: 'image/png' },
  { ext: '.jpg', mime: 'image/jpeg' },
  { ext: '.jpeg', mime: 'image/jpeg' },
  { ext: '.webp', mime: 'image/webp' },
]

function loadBuiltinStyleCover(rawId: string): { data: Buffer; mimeType: string } | null {
  const slug = BUILTIN_STYLE_SLUG_MAP.get(rawId.trim())
  if (!slug) return null
  const dir = dirname(fileURLToPath(import.meta.url))
  const candidateDirs = [
    join(dir, 'assets', 'comic-styles'),
    join(dir, '..', 'assets', 'comic-styles'),
    join(dir, '..', '..', 'assets', 'comic-styles'),
    join(process.cwd(), 'lib', 'assets', 'comic-styles'),
    join(process.cwd(), 'src', 'host', 'assets', 'comic-styles'),
  ]
  for (const baseDir of candidateDirs) {
    let best: { filePath: string; mime: string; mtimeMs: number } | null = null
    for (const { ext, mime } of STYLE_COVER_EXTS) {
      const candidate = join(baseDir, `${slug}${ext}`)
      if (!existsSync(candidate)) continue
      try {
        const st = statSync(candidate)
        if (!st.isFile()) continue
        if (!best || st.mtimeMs > best.mtimeMs) {
          best = { filePath: candidate, mime, mtimeMs: st.mtimeMs }
        }
      } catch {
        /* try next candidate */
      }
    }
    if (best) {
      try {
        return { data: readFileSync(best.filePath), mimeType: best.mime }
      } catch {
        /* try next directory */
      }
    }
  }
  return null
}

function handleComicError(cause: unknown): Response {
  if (cause instanceof VersionConflictError) {
    return json({ error: cause.message, errorCode: 'VERSION_CONFLICT' }, 409)
  }
  if (cause instanceof ComicError) {
    return json({ error: cause.message, errorCode: cause.code }, cause.status)
  }
  const msg = cause instanceof Error ? cause.message : String(cause)
  return error(msg, 500)
}

/**
 * 手绘漫画（Comic Studio）全量 Host API 路由：
 * 复用现有 `/api/paipiange.*` 命名空间与 Harness `connection.requestRejection` 鉴权。
 */
export function registerComicRoutes(deps: ApiDeps, register: RegisterRoute) {
  const { comics, comicRepo, settings, exports } = deps

  // ---- 能力矩阵与引擎偏好 ----
  register('/api/paipiange.comic.capabilities', ['GET'], async (request) => {
    try {
      const url = new URL(request.url)
      const engine = url.searchParams.get('engine') as ComicEngineKind | null
      const result = await comics.getCapabilities({
        engine: engine === 'online' || engine === 'comfyui' || engine === 'storydiffusion' ? engine : undefined,
        textBackendId: url.searchParams.get('textBackendId') || undefined,
        visionBackendId: url.searchParams.get('visionBackendId') || undefined,
        imageBackendId: url.searchParams.get('imageBackendId') || undefined,
        workflowId: url.searchParams.get('workflowId') || undefined,
      })
      return json({ ...result, prefs: settings.getComicPrefs() })
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 素材图片安全上传（魔数 + 20MB + 防像素炸弹） ----
  register('/api/paipiange.comic.upload', ['POST'], async (request) => {
    try {
      const url = new URL(request.url)
      const purpose = url.searchParams.get('purpose') || 'content'
      const rawName = request.headers.get('X-File-Name') || `comic-upload-${Date.now()}.png`
      const name = decodeHeaderFilename(rawName)
      const declaredMime = request.headers.get('Content-Type') || undefined
      const bytes = Buffer.from(await request.arrayBuffer())
      const asset = comics.uploadSourceImage({ name, bytes, declaredMime, purpose })
      return json({ asset }, 201)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 漫画生成任务入队 ----
  register('/api/paipiange.comic.enqueue', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as ComicEnqueueRequest | null
      if (!body) return error('请求体无效', 400)
      const result = await comics.enqueue(body)
      return json({ projectId: result.project.id, taskId: result.task.id, project: result.project, task: result.task }, 202)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 确认预览分镜后正式开始绘制 ----
  register('/api/paipiange.comic.start', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as { projectId?: string } | null
      if (!body?.projectId) return error('缺少 projectId', 400)
      const result = comics.startRenderingConfirmedStoryboard(body.projectId)
      return json({ projectId: result.project.id, taskId: result.task.id, project: result.project, task: result.task }, 202)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 作品查询 / 编辑（版本冲突 409） ----
  register('/api/paipiange.comic.project', ['GET', 'PATCH', 'DELETE'], async (request) => {
    try {
      const url = new URL(request.url)
      if (request.method === 'GET') {
        const id = url.searchParams.get('id') ?? ''
        if (!id) return error('缺少 id', 400)
        comics.reconcile()
        const project = comicRepo.getProject(id)
        if (!project) return error('作品不存在', 404)
        const task = project.taskId ? deps.tasks.getById(project.taskId) : null
        return json({ project, task })
      }

      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id') ?? ''
        if (!id) return error('缺少 id', 400)
        const res = comics.deleteProject(id)
        return res.deleted ? json({ ok: true, cleanedAssets: res.cleanedAssets }) : error('作品不存在', 404)
      }

      const body = (await request.json().catch(() => null)) as {
        id?: string
        version?: number
        title?: string
        description?: string
        tags?: string[]
        storyboard?: ComicStoryboard
        reorderPanelIds?: string[]
        restorePanel?: { panelIndex: number; version: number }
      } | null
      const id = body?.id || url.searchParams.get('id') || ''
      if (!id || !body) return error('缺少项目 id 或更新内容', 400)

      if (Array.isArray(body.reorderPanelIds) && body.reorderPanelIds.length > 0) {
        comicRepo.reorderPanels(id, body.reorderPanelIds)
      }
      if (body.restorePanel) {
        comicRepo.restorePanelVersion(id, body.restorePanel.panelIndex, body.restorePanel.version)
      }
      if (body.storyboard) {
        const current = comicRepo.getProject(id)
        if (!current) return error('作品不存在', 404)
        comicRepo.syncPanelsFromStoryboard(id, body.storyboard, current.settings.textPlacement)
      }

      const updated = comicRepo.updateProject(
        id,
        {
          ...(body.title !== undefined ? { title: body.title.trim().slice(0, 120) } : {}),
          ...(body.description !== undefined ? { description: body.description.slice(0, 3000) } : {}),
          ...(Array.isArray(body.tags) ? { tags: body.tags.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean) } : {}),
          ...(body.storyboard ? { storyboard: body.storyboard } : {}),
        },
        typeof body.version === 'number' ? body.version : undefined,
      )
      if (!updated) return error('作品不存在', 404)
      return json({ project: updated })
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 历史分页列表 ----
  register('/api/paipiange.comic.projects', ['GET'], async (request) => {
    try {
      const url = new URL(request.url)
      const limit = Number(url.searchParams.get('limit') ?? '50') || 50
      const offset = Number(url.searchParams.get('offset') ?? '0') || 0
      const query = url.searchParams.get('query') ?? undefined
      comics.reconcile()
      const projects = comicRepo.listProjects(limit, offset, query)
      return json({ projects })
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 重绘指定分镜或整组 ----
  register('/api/paipiange.comic.regenerate', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as {
        projectId?: string
        scope?: 'panel' | 'all'
        panelIndex?: number
        seed?: number
        promptOverride?: string
      } | null
      if (!body?.projectId) return error('缺少 projectId', 400)
      const result = comics.regenerate({
        projectId: body.projectId,
        scope: body.scope === 'all' ? 'all' : 'panel',
        panelIndex: body.panelIndex,
        seed: body.seed,
        promptOverride: body.promptOverride,
      })
      return json({ project: result.project, task: result.task }, 202)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 中文重新排版（不重新调用生图模型） ----
  register('/api/paipiange.comic.compose', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as {
        projectId?: string
        panelIndex?: number
        caption?: string
        dialogues?: ComicDialogue[]
        placement?: ComicTextPlacement
      } | null
      if (!body?.projectId || !Number.isInteger(body.panelIndex)) {
        return error('缺少 projectId 或 panelIndex', 400)
      }
      const result = await comics.recomposePanel({
        projectId: body.projectId,
        panelIndex: body.panelIndex!,
        caption: body.caption,
        dialogues: body.dialogues,
        placement: body.placement,
      })
      return json(result)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 内置画风封面图片（支持直接替换 assets/comic-styles/<slug>.{png,jpg,jpeg,webp}） ----
  register('/api/paipiange.comic.style.cover', ['GET'], async (request) => {
    try {
      const id = new URL(request.url).searchParams.get('id') ?? ''
      if (!BUILTIN_STYLE_SLUG_MAP.has(id.trim())) {
        return error('内置画风封面不存在', 404)
      }
      const cover = loadBuiltinStyleCover(id)
      if (!cover) {
        return error('内置画风封面资源缺失', 404)
      }
      return new Response(new Uint8Array(cover.data), {
        headers: {
          'Content-Type': cover.mimeType,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 风格库：内置 + 我的风格 ----
  register('/api/paipiange.comic.styles', ['GET'], async (request) => {
    try {
      const query = new URL(request.url).searchParams.get('query') ?? undefined
      return json(comics.styleService.listAll(query))
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 风格 CRUD ----
  register('/api/paipiange.comic.style', ['POST', 'PATCH', 'DELETE'], async (request) => {
    try {
      const url = new URL(request.url)
      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id') ?? ''
        if (!id) return error('缺少 id', 400)
        const ok = comics.styleService.deleteStyle(id)
        return ok ? json({ ok: true }) : error('风格不存在', 404)
      }
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) return error('请求体无效', 400)
      if (request.method === 'POST') {
        const style = comics.styleService.createStyle(body)
        return json({ style }, 201)
      }
      const id = (typeof body.id === 'string' && body.id) || url.searchParams.get('id') || ''
      if (!id) return error('缺少风格 id', 400)
      const style = comics.styleService.updateStyle(id, body)
      return json({ style })
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  register('/api/paipiange.comic.style.duplicate', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as { sourceId?: string; name?: string } | null
      if (!body?.sourceId) return error('缺少 sourceId', 400)
      const style = comics.styleService.duplicateStyle(body.sourceId, body.name)
      return json({ style }, 201)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  register('/api/paipiange.comic.style.analyze', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as {
        description?: string
        referenceAssetIds?: string[]
        textBackendId?: string
        textModel?: string
        visionBackendId?: string
        visionModel?: string
      } | null
      if (!body) return error('请求体无效', 400)
      const analysis = await comics.analyzeStyle(body, request.signal)
      return json({ analysis })
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 风格导入（支持 preview 校验预览与 confirm 确认保存） ----
  register('/api/paipiange.comic.style.import', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as {
        mode?: 'preview' | 'confirm'
        format?: 'md' | 'txt' | 'json' | 'zip'
        textContent?: string
        zipBase64?: string
        overrideStyle?: Record<string, unknown>
        conflictStrategy?: 'save-as-new' | 'overwrite'
      } | null
      if (!body?.format || !['md', 'txt', 'json', 'zip'].includes(body.format)) {
        return error('请指定有效的导入格式（md / txt / json / zip）', 400)
      }
      const zipBytes = body.format === 'zip' && body.zipBase64
        ? Buffer.from(body.zipBase64, 'base64')
        : undefined
      if (body.mode === 'confirm') {
        const res = comics.styleService.confirmImport({
          format: body.format,
          textContent: body.textContent,
          zipBytes,
          overrideStyle: body.overrideStyle,
          conflictStrategy: body.conflictStrategy,
        })
        return json(res, 201)
      }
      const preview = comics.styleService.previewImport({
        format: body.format,
        textContent: body.textContent,
        zipBytes,
      })
      return json({
        preview: preview.preview,
        conflictStyleId: preview.conflictStyleId,
        conflictStyleName: preview.conflictStyleName,
      })
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 风格包导出 ZIP ----
  register('/api/paipiange.comic.style.export', ['GET'], async (request) => {
    try {
      const url = new URL(request.url)
      const id = url.searchParams.get('id') ?? ''
      if (!id) return error('缺少 id', 400)
      const includeRefs = url.searchParams.get('includeRefs') !== 'false'
      const pkg = comics.styleService.exportStyleZip(id, includeRefs)
      return new Response(new Uint8Array(pkg.data), {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(pkg.fileName)}`,
          'Cache-Control': 'no-store',
        },
      })
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- ComfyUI 工作流管理 ----
  register('/api/paipiange.comic.workflows', ['GET'], async (request) => {
    try {
      const backendId = new URL(request.url).searchParams.get('backendId') || undefined
      return json({ workflows: comicRepo.listWorkflows(backendId) })
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  register('/api/paipiange.comic.workflow', ['POST', 'PATCH', 'DELETE'], async (request) => {
    try {
      const url = new URL(request.url)
      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id') ?? ''
        if (!id) return error('缺少 id', 400)
        return comicRepo.deleteWorkflow(id) ? json({ ok: true }) : error('工作流不存在', 404)
      }
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) return error('请求体无效', 400)
      const wf = comics.saveComfyWorkflow(body as any)
      return json({ workflow: wf }, request.method === 'POST' ? 201 : 200)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- 固定角色库（P1） ----
  register('/api/paipiange.comic.characters', ['GET'], async () => {
    return json({ characters: comicRepo.listCharacters() })
  })

  register('/api/paipiange.comic.character', ['POST', 'PATCH', 'DELETE'], async (request) => {
    try {
      const url = new URL(request.url)
      if (request.method === 'DELETE') {
        const id = url.searchParams.get('id') ?? ''
        if (!id) return error('缺少 id', 400)
        return comicRepo.deleteCharacter(id) ? json({ ok: true }) : error('角色不存在', 404)
      }
      const body = (await request.json().catch(() => null)) as {
        id?: string
        name?: string
        description?: string
        referenceAssetIds?: string[]
        tags?: string[]
      } | null
      if (!body?.name?.trim()) return error('角色名称不能为空', 400)
      const character = comicRepo.saveCharacter({
        id: body.id,
        name: body.name,
        description: body.description ?? '',
        referenceAssetIds: body.referenceAssetIds,
        tags: body.tags,
      })
      return json({ character }, request.method === 'POST' ? 201 : 200)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  // ---- StoryDiffusion 配置（密钥留 Host，返回脱敏摘要） & 引擎测试 & 硬件环境检测 ----
  register('/api/paipiange.comic.storydiffusion', ['GET', 'PUT'], async (request) => {
    if (request.method === 'GET') {
      return json({ config: settings.getStoryDiffusionSummary() })
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return error('请求体无效', 400)
    return json({ config: settings.setStoryDiffusionConfig(body as any) })
  })

  register('/api/paipiange.comic.engine.test', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as {
        engine?: ComicEngineKind
        backendId?: string
        workflowId?: string
        storyDiffusion?: { endpoint?: string; token?: string }
      } | null
      if (!body?.engine || !['online', 'comfyui', 'storydiffusion'].includes(body.engine)) {
        return error('请指定有效的引擎类型（online / comfyui / storydiffusion）', 400)
      }
      const res = await comics.testEngine({
        engine: body.engine,
        backendId: body.backendId,
        workflowId: body.workflowId,
        storyDiffusion: body.storyDiffusion,
      })
      return json(res)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  register('/api/paipiange.comic.engine.env', ['GET'], async () => {
    return json({ env: comics.inspectLocalEnvironment() })
  })

  // ---- 导出（ZIP / 长图 / 四格图 / 小红书图集包）与安全下载 ----
  // 注：`/api/paipiange.comic.export` 已被既有 Q 版情侣漫画发布模块（publish.ts）占用，
  // 手绘漫画导出使用独立的 `.comic.project.export` 路由以避免冲突。
  register('/api/paipiange.comic.project.export', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as ComicExportOptions | null
      if (!body?.projectId || !body.format) return error('缺少 projectId 或 format', 400)
      const result = await comics.exportProject(body)
      return json({ export: result }, 201)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  register('/api/paipiange.comic.project.export.download', ['GET'], async (request) => {
    try {
      const relativePath = new URL(request.url).searchParams.get('path') ?? ''
      if (!relativePath || !relativePath.startsWith('exports/') || relativePath.includes('..')) {
        return error('非法导出文件路径', 400)
      }
      const abs = exports.resolveAbsolute(relativePath)
      const data = readFileSync(abs)
      const fileName = relativePath.split('/').pop() || 'comic-export.zip'
      const mimeType = fileName.endsWith('.png') ? 'image/png' : 'application/zip'
      return new Response(new Uint8Array(data), {
        headers: {
          'Content-Type': mimeType,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
          'Cache-Control': 'no-store',
        },
      })
    } catch {
      return error('导出文件不存在或不可读', 404)
    }
  })

  // ---- P2：项目 JSON 安全重新导入、批量任务、一键公众号草稿 ----
  register('/api/paipiange.comic.project.import', ['POST'], async (request) => {
    try {
      const body = await request.json().catch(() => null)
      const project = comics.importProjectJson(body)
      return json({ project }, 201)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  register('/api/paipiange.comic.batch', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as {
        items?: Array<{ title?: string; text: string; styleId?: string }>
        baseRequest?: Omit<ComicEnqueueRequest, 'sourceBlocks' | 'idempotencyKey'>
      } | null
      if (!body?.items || !body.baseRequest) return error('缺少批量项目列表或基础配置', 400)
      const created = await comics.enqueueBatch({ items: body.items, baseRequest: body.baseRequest })
      return json({ created }, 202)
    } catch (cause) {
      return handleComicError(cause)
    }
  })

  register('/api/paipiange.comic.wechat', ['POST'], async (request) => {
    try {
      const body = (await request.json().catch(() => null)) as {
        projectId?: string
        author?: string
        digest?: string
      } | null
      if (!body?.projectId) return error('缺少 projectId', 400)
      const result = await comics.syncWechatDraft({
        projectId: body.projectId,
        author: body.author,
        digest: body.digest,
      })
      return json(result, 201)
    } catch (cause) {
      return handleComicError(cause)
    }
  })
}

function decodeHeaderFilename(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}
