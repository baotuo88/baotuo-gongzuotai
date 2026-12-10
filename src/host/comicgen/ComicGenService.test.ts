import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../index'
import { composePanelChineseText } from './ComicCompositor'
import { findPdfBrowser } from '../storybook/StorybookExportService'
import { applyComfyWorkflowMapping, validateComfyApiWorkflow } from '../imagegen/ComfyUIProvider'
import { ImageGenService } from '../imagegen/ImageGenService'
import { WechatPublishService } from '../publish/WechatPublishService'
import { GenerationQueue } from '../queue/GenerationQueue'
import { registerGenerationHandlers } from '../queue/generationHandlers'
import { AssetRepository } from '../storage/assetRepository'
import { ComicRepository, VersionConflictError } from '../storage/comicRepository'
import { ComicStyleRepository } from '../storage/comicStyleRepository'
import { PaipiangeDatabase } from '../storage/database'
import { latestSchemaVersion } from '../storage/migrations'
import { SettingsRepository } from '../storage/SettingsRepository'
import { TaskRepository } from '../storage/taskRepository'
import type { LlmService } from '../textgen/types'
import { ComicGenService } from './ComicGenService'
import { extractZipSafely } from './StyleImporter'

const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d240000001049444154789c63f8cfc0f01f04180000040001c69c5b220000000049454e44ae426082',
  'hex',
)

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

function createMockLlm(storyboardJson: Record<string, unknown>): LlmService {
  const payload = JSON.stringify(storyboardJson)
  return {
    listProviders: () => [{ provider: 'mock-provider' }],
    prepareCall: async () => ({
      async *stream() {
        yield { type: 'text-delta', index: 0, text: payload }
        yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 240 } }
        yield { type: 'finish', reason: 'stop' }
      },
    }),
  }
}

async function createTestHarness(opts?: {
  storyboard?: Record<string, unknown>
  failOnAttempt?: number
}) {
  const dir = mkdtempSync(join(tmpdir(), 'paipiange-comic-test-'))
  tempDirs.push(dir)
  const storage = await PaipiangeDatabase.open({ dataRoot: dir })
  const assets = new AssetRepository(storage.db, storage.paths)
  const settings = new SettingsRepository(storage.db)
  const tasks = new TaskRepository(storage.db)
  const comicRepo = new ComicRepository(storage.db)
  const comicStyles = new ComicStyleRepository(storage.db)
  const queue = new GenerationQueue(tasks, { concurrency: 1, retryBaseDelayMs: 10 })
  const wechat = new WechatPublishService(() => settings.getWechatChannelConfig())

  let imageGenCalls = 0
  const storyboard = opts?.storyboard ?? {
    title: '回家后的生日惊喜',
    description: '平凡日子里最温暖的小确幸。',
    tags: ['手绘漫画', '日常'],
    characters: [
      { id: 'female', name: '女孩', description: 'brown curly hair, pink cardigan', referenceAssetIds: [] },
    ],
    pages: [
      { index: 1, scene: '下班路上', caption: '忙碌的一天结束了。', dialogues: [], imagePrompt: 'chibi girl walking home at dusk', negativePrompt: 'watermark', characterIds: ['female'] },
      { index: 2, scene: '推开家门', caption: '门后亮着暖暖的灯光。', dialogues: [{ speakerId: 'female', text: '咦？' }], imagePrompt: 'chibi girl opening warm lit apartment door', negativePrompt: 'watermark', characterIds: ['female'] },
    ],
  }

  const llm = createMockLlm(storyboard)
  const comics = new ComicGenService({
    comics: comicRepo,
    comicStyles,
    assets,
    settings,
    tasks,
    queue,
    paths: storage.paths,
    buildImageGen: () => new ImageGenService(),
    wechat,
    llm,
    providerFactory: () => ({
      kind: 'online',
      async generatePanel(input) {
        imageGenCalls += 1
        if (opts?.failOnAttempt && imageGenCalls === opts.failOnAttempt) {
          throw new Error('模拟上游临时失败')
        }
        return {
          panelIndex: input.panelIndex,
          data: VALID_PNG,
          mimeType: 'image/png',
          seed: 1000 + imageGenCalls,
        }
      },
    }),
  })

  registerGenerationHandlers(queue, {
    assets,
    settings,
    buildImageGen: () => new ImageGenService(),
    llm,
    comics,
  })
  queue.onTaskChange(() => comics.reconcile())
  queue.start()

  return {
    storage,
    assets,
    settings,
    tasks,
    comicRepo,
    comicStyles,
    queue,
    comics,
    getImageGenCalls: () => imageGenCalls,
  }
}

async function waitUntil(pred: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error('Timed out waiting for comic task settlement')
}

describe('Comic Studio Host Integration (real temp SQLite + explicit mock provider)', () => {
  it('migrates cleanly to v12, preserves existing tasks, enforces ComfyUI API workflow mapping', async () => {
    const h = await createTestHarness()
    try {
      expect(latestSchemaVersion).toBeGreaterThanOrEqual(12)
      const legacyTask = h.tasks.start({ kind: 'text', input: { topic: 'legacy' } })
      h.tasks.markSuccess(legacyTask.id, { text: 'ok' })
      expect(h.tasks.getById(legacyTask.id)?.status).toBe('success')

      // 拒绝 ComfyUI UI 版图格式
      const uiFormat = validateComfyApiWorkflow({ nodes: [], links: [] })
      expect(uiFormat.ok).toBe(false)

      // 正确注入 API 工作流节点映射
      const apiWf = {
        '3': { class_type: 'KSampler', inputs: { seed: 1 } },
        '5': { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512 } },
        '6': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
        '7': { class_type: 'CLIPTextEncode', inputs: { text: '' } },
        '9': { class_type: 'SaveImage', inputs: { images: ['8', 0] } },
      }
      const mapped = applyComfyWorkflowMapping(
        apiWf,
        {
          schemaVersion: 1,
          capabilities: ['textToImage'],
          inputs: {
            positivePrompt: { nodeId: '6', input: 'text' },
            negativePrompt: { nodeId: '7', input: 'text' },
            width: { nodeId: '5', input: 'width' },
            height: { nodeId: '5', input: 'height' },
            seed: { nodeId: '3', input: 'seed' },
          },
          outputNodeIds: ['9'],
        },
        { positivePrompt: 'chibi cat', negativePrompt: 'blur', width: 896, height: 1152, seed: 42 },
      ) as Record<string, { inputs: Record<string, unknown> }>
      expect(mapped['6'].inputs.text).toBe('chibi cat')
      expect(mapped['5'].inputs.width).toBe(896)
      expect(mapped['3'].inputs.seed).toBe(42)
    } finally {
      h.queue.stop()
      h.storage.close()
    }
  })

  it('runs enqueue (idempotent) -> storyboard -> panels -> edit text without regen -> regen preserving history -> ZIP export -> delete cleanup', async () => {
    const h = await createTestHarness({ failOnAttempt: 4 })
    try {
      // 1. 幂等入队（相同 idempotencyKey 返回同一 project/task）
      const req = {
        idempotencyKey: 'idem-001',
        sourceBlocks: [{ id: 's1', type: 'text' as const, order: 0, text: '女孩下班回家发现生日惊喜' }],
        style: { mode: 'builtin' as const },
        pageCount: 2,
        aspectRatio: '3:4' as const,
        engine: 'online' as const,
        textPlacement: 'none' as const,
      }
      const first = await h.comics.enqueue(req)
      const second = await h.comics.enqueue(req)
      expect(second.project.id).toBe(first.project.id)
      expect(second.task.id).toBe(first.task.id)
      expect(first.task.kind).toBe('comic')

      // 等待队列完成
      await waitUntil(() => {
        const p = h.comicRepo.getProject(first.project.id)
        return p?.status === 'completed' || p?.status === 'failed'
      })

      const done = h.comicRepo.getProject(first.project.id)!
      expect(done.status).toBe('completed')
      expect(done.panels).toHaveLength(2)
      expect(done.panels[0].rawAssetId).toBeTruthy()
      expect(h.getImageGenCalls()).toBe(2)

      // 2. 乐观锁版本冲突测试
      expect(() => h.comicRepo.updateProject(done.id, { title: '过期写入' }, done.version - 1)).toThrow(VersionConflictError)

      // 3. 修改中文对白重新排版不重新请求生图 Provider
      const beforeCalls = h.getImageGenCalls()
      const recomposed = await h.comics.recomposePanel({
        projectId: done.id,
        panelIndex: 1,
        caption: '修改后的温暖旁白',
        placement: 'none',
      })
      expect(recomposed.panel.caption).toBe('修改后的温暖旁白')
      expect(h.getImageGenCalls()).toBe(beforeCalls)

      // 4. 成功单张重绘保留旧版本历史
      const oldRawId = done.panels[0].rawAssetId!
      const regenOk = h.comics.regenerate({ projectId: done.id, scope: 'panel', panelIndex: 1 })
      await waitUntil(() => {
        const t = h.tasks.getById(regenOk.task.id)
        return t?.status === 'success' || t?.status === 'failed'
      })
      const afterRegen = h.comicRepo.getProject(done.id)!
      expect(afterRegen.panels[0].rawAssetId).not.toBe(oldRawId)
      expect(afterRegen.panels[0].history.some((v) => v.rawAssetId === oldRawId)).toBe(true)

      // 5. 第 4 次生图模拟失败：重绘失败必须保留原图不丢失
      const preFailRawId = afterRegen.panels[1].rawAssetId!
      const regenFail = h.comics.regenerate({ projectId: done.id, scope: 'panel', panelIndex: 2 })
      await waitUntil(() => {
        const t = h.tasks.getById(regenFail.task.id)
        return t?.status === 'failed' || t?.status === 'success'
      })
      const afterFail = h.comicRepo.getProject(done.id)!
      expect(afterFail.panels[1].rawAssetId).toBe(preFailRawId)

      // 6. 完整 ZIP 导出校验（含必需文件、HTML 安全转义无脚本、不含密钥）
      const exported = await h.comics.exportProject({ projectId: done.id, format: 'zip' })
      const zipPath = join(h.storage.paths.root, exported.relativePath)
      const entries = extractZipSafely(readFileSync(zipPath))
      const names = entries.map((e) => e.name)
      expect(names).toContain('cover.png')
      expect(names).toContain('article.txt')
      expect(names).toContain('article.md')
      expect(names).toContain('article.html')
      expect(names).toContain('images/01.png')
      expect(names).toContain('images/02.png')
      expect(names).toContain('prompts/storyboard.json')
      expect(names).toContain('prompts/prompts.txt')
      expect(names).toContain('project.json')

      const htmlText = entries.find((e) => e.name === 'article.html')!.data.toString('utf8')
      expect(htmlText).not.toContain('<script')
      expect(htmlText).toContain('data:image/png;base64,')

      const projectJson = JSON.parse(entries.find((e) => e.name === 'project.json')!.data.toString('utf8'))
      expect(JSON.stringify(projectJson)).not.toContain('apiKey')

      // 7. 项目 JSON 安全重导入
      const reimported = h.comics.importProjectJson(projectJson)
      expect(reimported.panels).toHaveLength(2)
      expect(reimported.status).toBe('awaiting_confirm')

      // 8. 删除作品时仅清理孤立产物，不影响其他作品
      const deleted = h.comics.deleteProject(done.id)
      expect(deleted.deleted).toBe(true)
      expect(h.comicRepo.getProject(done.id)).toBeNull()
      expect(h.comicRepo.getProject(reimported.id)).not.toBeNull()
    } finally {
      h.queue.stop()
      h.storage.close()
    }
  })

  it('guards built-in styles from modification/deletion and supports duplicate + CRUD', async () => {
    const h = await createTestHarness()
    try {
      expect(() => h.comics.styleService.updateStyle('builtin-warm-pink-couple', { name: '篡改' })).toThrow(/不可直接修改/)
      expect(() => h.comics.styleService.deleteStyle('builtin-warm-pink-couple')).toThrow(/不能删除/)

      const copy = h.comics.styleService.duplicateStyle('builtin-warm-pink-couple', '我的暖粉变体')
      expect(copy.isBuiltin).toBe(false)
      expect(copy.name).toBe('我的暖粉变体')

      const updated = h.comics.styleService.updateStyle(copy.id, { isFavorite: true })
      expect(updated.isFavorite).toBe(true)
      expect(h.comics.styleService.deleteStyle(copy.id)).toBe(true)
    } finally {
      h.queue.stop()
      h.storage.close()
    }
  })

  it('enforces Harness connection auth (401) on comic routes and renders real Chinese overlay PNG via local Edge/Chrome when available', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paipiange-comic-auth-'))
    tempDirs.push(dir)
    const routes = new Map<string, (req: IncomingMessage, res: ServerResponse) => void | Promise<void>>()
    let pluginCleanup: () => void = () => {}
    const ctx = {
      webServer: {
        register: ({ path, handler }: { path: string; handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void> }) => {
          if (routes.has(path)) throw new Error(`Duplicate route registered: ${path}`)
          routes.set(path, handler)
          return () => { routes.delete(path) }
        },
      },
      connection: {
        requestRejection(request: IncomingMessage) {
          return request.headers['x-harness-auth'] === 'ok' ? undefined : { reason: 'untrusted' }
        },
      },
      effect(setup: () => (() => void)) {
        pluginCleanup = setup()
      },
    } as Parameters<typeof apply>[0]

    await apply(ctx as Parameters<typeof apply>[0], { dataRoot: dir })
    const server = createServer(async (req, res) => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
      const handler = routes.get(path)
      if (!handler) { res.statusCode = 404; res.end(); return }
      await handler(req, res)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

    try {
      // 未鉴权请求必须被拒绝（401）
      const unauth = await fetch(`${baseUrl}/api/paipiange.comic.styles`)
      expect(unauth.status).toBe(401)

      // 鉴权通过后可正常读取 12 套内置画风与能力矩阵
      const authStyles = await fetch(`${baseUrl}/api/paipiange.comic.styles`, {
        headers: { 'x-harness-auth': 'ok' },
      })
      expect(authStyles.status).toBe(200)
      const stylesData = (await authStyles.json()) as { builtin: unknown[]; saved: unknown[] }
      expect(stylesData.builtin.length).toBeGreaterThanOrEqual(12)

      // 内置画风封面图片路由：未鉴权 401、合法 ID 返回真实 PNG、非法/越权路径 404
      const unauthCover = await fetch(`${baseUrl}/api/paipiange.comic.style.cover?id=builtin-warm-pink-couple`)
      expect(unauthCover.status).toBe(401)
      const okCover = await fetch(`${baseUrl}/api/paipiange.comic.style.cover?id=builtin-warm-pink-couple`, {
        headers: { 'x-harness-auth': 'ok' },
      })
      expect(okCover.status).toBe(200)
      expect(okCover.headers.get('content-type')).toBe('image/png')
      const coverBytes = Buffer.from(await okCover.arrayBuffer())
      expect(coverBytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true)
      const badCover = await fetch(`${baseUrl}/api/paipiange.comic.style.cover?id=..%2F..%2Fpackage.json`, {
        headers: { 'x-harness-auth': 'ok' },
      })
      expect(badCover.status).toBe(404)

      // 验证中文排版合成器（若本机存在 Edge/Chrome 则验证真实 PNG 渲染）
      const composed = await composePanelChineseText({
        rawImageBytes: VALID_PNG,
        rawMimeType: 'image/png',
        width: 400,
        height: 500,
        caption: '原来被惦记，就是生活里的小幸福。',
        dialogues: [{ speakerId: 'female', text: '生日快乐！' }],
        speakerNames: { female: '女孩' },
        placement: 'bottom',
      })
      expect(composed.data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true)
      if (findPdfBrowser()) {
        expect(composed.renderedText).toBe(true)
        expect(composed.height).toBeGreaterThan(500)
      } else {
        expect(composed.renderedText).toBe(false)
        expect(composed.warning).toContain('未检测到本机 Edge/Chrome')
        expect(composed.height).toBe(500)
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      pluginCleanup()
    }
  }, 30_000)
})
