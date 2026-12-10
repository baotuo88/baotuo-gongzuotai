import { existsSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultStorybookSettings } from '../../shared/storybook/presets'
import type { StoryPlan } from '../../shared/storybook/types'
import { PaipiangeDatabase } from '../storage/database'
import { StorybookRepository } from '../storage/StorybookRepository'
import { TaskRepository } from '../storage/taskRepository'
import { AssetRepository } from '../storage/assetRepository'
import { SettingsRepository } from '../storage/SettingsRepository'
import { GenerationQueue, QueueTaskError } from '../queue/GenerationQueue'
import { registerGenerationHandlers } from '../queue/generationHandlers'
import type { LlmService } from '../textgen/types'
import { StorybookService, storybookQueueError } from './StorybookService'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII=', 'base64')
const cleanups: Array<() => void> = []
afterEach(() => { vi.unstubAllGlobals(); for (const cleanup of cleanups.splice(0).reverse()) cleanup() })

function plan(pages = 12): StoryPlan {
  const page = (pageNo: number) => ({ pageNo, title: `旅程${pageNo}`, text: '小星与伙伴在森林里帮助迷路的小兔子，大家一起找到回家的路。', visualBrief: `场景${pageNo}`, characterIds: ['hero'], scene: '森林', composition: '中景' })
  return { schemaVersion: 1, title: '小星的森林旅程', summary: '虚构人物帮助小动物的原创故事', storyBible: { style: 'watercolor', palette: ['暖金色'], characters: [{ id: 'hero', name: '小星', appearance: '短发、黄色上衣、蓝色长裤的虚构人物' }], continuityRules: ['发型和服装保持一致'] }, cover: page(0), pages: Array.from({ length: pages }, (_, index) => page(index + 1)) }
}

async function eventually(check: () => boolean) {
  for (let i = 0; i < 200; i++) { if (check()) return; await new Promise((resolve) => setTimeout(resolve, 10)) }
  throw new Error('测试队列未在期限内完成')
}

async function setup(options: { direct?: boolean; pageCount?: number; invalidPlan?: boolean; failPage?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'storybook-service-'))
  const storage = await PaipiangeDatabase.open({ dataRoot: root, seedBuiltin: false })
  cleanups.push(() => { storage.close(); rmSync(root, { recursive: true, force: true }) })
  const books = new StorybookRepository(storage.db)
  const tasks = new TaskRepository(storage.db)
  const settings = new SettingsRepository(storage.db)
  const assets = new AssetRepository(storage.db, storage.paths)
  const imageBackend = settings.createBackend({ kind: 'llm-image', name: '测试图片后端', llm: { baseUrl: 'https://image.example.invalid/v1', apiKey: '', model: 'test-image' } })
  const textBackend = settings.createBackend({ kind: 'llm-text', name: '测试文字后端', text: { provider: 'test-provider', model: 'test-text', ...(options.direct ? { baseUrl: 'https://text.example.invalid/v1' } : {}) } })
  const output = options.invalidPlan ? '{"pages":[]}' : JSON.stringify(plan(options.pageCount ?? 12))
  const prepareCall = vi.fn(async () => ({ stream: async function* () { yield { type: 'text-delta', text: output }; yield { type: 'finish', reason: 'stop' } } }))
  const llm = { prepareCall } as unknown as LlmService
  const queue = new GenerationQueue(tasks, { concurrency: 4, retryBaseDelayMs: 0 })
  cleanups.push(() => queue.stop())
  const service = new StorybookService({ db: storage.db, books, tasks, assets, settings, queue, llm })
  let failPage = options.failPage ?? false
  const image = vi.fn(async (_backend: string, request: { prompt: string; image?: string }) => {
    if (failPage && request.prompt.includes('"visualBrief":"场景5"')) throw new QueueTaskError('测试第5页失败', 'test_failure', false)
    return [{ data: PNG, mimeType: 'image/png' }]
  })
  registerGenerationHandlers(queue, { assets, settings, llm, storybooks: service, buildImageGen: () => ({ generateByBackend: image, generate: image }) })
  queue.onTaskChange(() => service.reconcile())
  queue.start()
  let book = service.create({ ...defaultStorybookSettings, protagonistName: '小星', description: '短发、黄色上衣、蓝色长裤的虚构人物', requestedPages: options.pageCount ?? 12, textBackendId: textBackend.id, textModel: 'test-text', imageBackendId: imageBackend.id, imageModel: 'test-image' })
  const id = book.id
  book = service.consent(id, book.revision, { guardian: false, text: true, image: true, photo: false })
  const finish = async (ids: string[]) => eventually(() => ids.every((taskId) => ['success', 'failed', 'cancelled'].includes(tasks.getById(taskId)?.status ?? '')))
  const character = service.generateCharacter(id, book.revision, 'character-1')
  await finish(character.taskIds)
  expect(tasks.getById(character.taskIds[0])?.status).toBe('success')
  const verification = service.generateCharacter(id, service.book(id).revision, 'verify-1', true)
  await finish(verification.taskIds)
  expect(service.detail(id).imageCapability.verified).toBe(true)
  book = service.lock(id, service.book(id).revision, books.getCharacter(id).referenceAssetId!)
  return { id, book, books, tasks, settings, assets, queue, service, image, prepareCall, textBackend, imageBackend, finish, stopFailing: () => { failPage = false } }
}

describe('storybook service with explicitly mocked model providers', () => {
  it('persists 12 story pages plus cover, reuses references, deduplicates and retries only a failed page', async () => {
    const x = await setup({ failPage: true })
    const planTasks = x.service.plan(x.id, x.book.revision, 'plan-1', false)
    await x.finish(planTasks.taskIds)
    const detail = x.service.detail(x.id)
    expect(detail.pages).toHaveLength(13)
    expect(detail.book.confirmedPlanRevision).toBe(0)
    expect(() => x.service.generate(x.id, detail.book.planRevision, 'before-confirm')).toThrow()
    x.service.confirmPlan(x.id, detail.book.revision, detail.book.planRevision)
    const batch = x.service.generate(x.id, detail.book.planRevision, 'batch-1')
    expect(batch.accepted).toBe(13)
    expect(x.service.generate(x.id, detail.book.planRevision, 'batch-1').taskIds).toEqual(batch.taskIds)
    await x.finish(batch.taskIds)
    expect(x.service.detail(x.id).progress).toMatchObject({ success: 12, failed: 1, total: 13 })
    const successful = x.books.getPages(x.id).filter((page) => page.imageStatus === 'success').map((page) => page.imageAssetId)
    x.stopFailing()
    expect(x.service.control(x.id, 'retry').changed).toBe(1)
    await x.finish(batch.taskIds)
    expect(x.service.detail(x.id).progress.success).toBe(13)
    expect(x.books.getPages(x.id).filter((page) => page.pageNo !== 5).map((page) => page.imageAssetId)).toEqual(successful)
    expect(x.image.mock.calls.slice(1).every((call) => Boolean(call[1].image))).toBe(true)
    expect(x.assets.list()).toHaveLength(0)
    expect(x.assets.listOrphans().ids).toHaveLength(0)
    expect(x.tasks.getById(planTasks.taskIds[0])?.result.plan).toBeUndefined()
  })

  it('retries one failed page using its existing task and rejects a foreign page target', async () => {
    const x = await setup({ pageCount: 8, failPage: true })
    await x.finish(x.service.plan(x.id, x.book.revision, 'plan-eight', false).taskIds)
    const detail = x.service.detail(x.id)
    x.service.confirmPlan(x.id, detail.book.revision, detail.book.planRevision)
    const batch = x.service.generate(x.id, detail.book.planRevision, 'images-eight')
    await x.finish(batch.taskIds)
    const failedPage = x.service.detail(x.id).pages.find((page) => page.pageNo === 5)!
    const failedTask = x.books.listTaskLinks(x.id).find((link) => link.pageId === failedPage.id)!
    expect(x.tasks.getById(failedTask.taskId)?.status).toBe('failed')
    expect(() => x.service.control(x.id, 'retry', 'foreign-page')).toThrow(expect.objectContaining({ status: 404 }))
    x.stopFailing()
    expect(x.service.control(x.id, 'retry', failedPage.id).changed).toBe(1)
    expect(x.service.control(x.id, 'retry', failedPage.id).changed).toBe(0)
    await x.finish([failedTask.taskId])
    expect(x.books.listTaskLinks(x.id).filter((link) => link.pageId === failedPage.id)).toHaveLength(1)
    expect(x.tasks.getById(failedTask.taskId)?.attempt).toBe(2)
    expect(x.service.detail(x.id).progress.success).toBe(9)
  })

  it('completes an eight-page direct-text book with a cover through independent image tasks', async () => {
    const x = await setup({ direct: true, pageCount: 8 })
    const fetchMock = vi.fn(async () => Response.json({ choices: [{ message: { content: JSON.stringify(plan(8)) } }] }))
    vi.stubGlobal('fetch', fetchMock)
    await x.finish(x.service.plan(x.id, x.book.revision, 'direct-eight', false).taskIds)
    const detail = x.service.detail(x.id)
    expect(detail.pages.map((page) => page.pageNo)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
    x.service.confirmPlan(x.id, detail.book.revision, detail.book.planRevision)
    const batch = x.service.generate(x.id, detail.book.planRevision, 'eight-images')
    await x.finish(batch.taskIds)
    expect(x.service.detail(x.id).progress).toMatchObject({ total: 9, success: 9, failed: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(x.prepareCall).not.toHaveBeenCalled()
  })

  it('rolls back source removal on deletion failure and preserves the locked reference after deletion', async () => {
    const x = await setup({ pageCount: 8 })
    x.service.unlock(x.id, x.service.book(x.id).revision)
    const source = x.assets.save({ kind: 'image', name: 'synthetic-source.png', mimeType: 'image/png', data: PNG, privateBookId: x.id, privatePurpose: 'source' })
    x.books.saveCharacter(x.id, x.service.book(x.id).revision, { sourceAssetId: source.id })
    const reference = x.books.getCharacter(x.id).referenceAssetId!
    x.service.lock(x.id, x.service.book(x.id).revision, reference)
    const before = x.service.book(x.id)
    const character = x.books.getCharacter(x.id)
    const deletion = vi.spyOn(x.assets, 'hardDelete').mockReturnValueOnce(false)
    expect(() => x.service.removeSource(x.id, before.revision)).toThrow(expect.objectContaining({ status: 409 }))
    expect(x.service.book(x.id)).toEqual(before)
    expect(x.books.getCharacter(x.id)).toEqual(character)
    expect(existsSync(x.assets.resolveAbsolutePath(source))).toBe(true)
    deletion.mockRestore()
    x.service.removeSource(x.id, before.revision)
    expect(x.books.getCharacter(x.id)).toMatchObject({ sourceAssetId: null, referenceAssetId: reference, lockedAt: character.lockedAt, referenceVersion: character.referenceVersion })
    expect(x.assets.getById(source.id)).toBeNull()
    expect(existsSync(x.assets.resolveAbsolutePath(source))).toBe(false)
  })

  it('waits for a cancelled photo-dependent request to settle before deleting the source', async () => {
    const x = await setup({ pageCount: 8 })
    x.service.unlock(x.id, x.service.book(x.id).revision)
    const source = x.assets.save({ kind: 'image', name: 'synthetic-source.png', mimeType: 'image/png', data: PNG, privateBookId: x.id, privatePurpose: 'source' })
    x.books.saveCharacter(x.id, x.service.book(x.id).revision, { sourceAssetId: source.id })
    x.service.consent(x.id, x.service.book(x.id).revision, { guardian: true, text: true, image: true, photo: true })
    let release!: () => void
    x.image.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve })
      return [{ data: PNG, mimeType: 'image/png' }]
    })
    const [taskId] = x.service.generateCharacter(x.id, x.service.book(x.id).revision, 'photo-character').taskIds
    await eventually(() => Boolean(release))
    try {
      x.queue.cancel(taskId)
      expect(x.tasks.getById(taskId)?.status).toBe('cancelled')
      expect(() => x.service.removeSource(x.id, x.service.book(x.id).revision)).toThrow(/等待任务结束/)
      expect(x.assets.getById(source.id)).not.toBeNull()
    } finally { release() }
    await eventually(() => !x.queue.isExecuting(taskId))
    x.service.removeSource(x.id, x.service.book(x.id).revision)
    expect(x.tasks.getById(taskId)?.queuePayload).toBeNull()
    expect(x.assets.getById(source.id)).toBeNull()
  })

  it('cancels queued old-page tasks before applying a replacement plan', async () => {
    const x = await setup({ pageCount: 8 })
    await x.finish(x.service.plan(x.id, x.book.revision, 'first-plan', false).taskIds)
    const detail = x.service.detail(x.id)
    x.service.confirmPlan(x.id, detail.book.revision, detail.book.planRevision)
    x.queue.stop()
    const old = x.service.generate(x.id, detail.book.planRevision, 'old-pages')
    const next = x.service.plan(x.id, x.service.book(x.id).revision, 'replacement', true)
    expect(old.taskIds.every((id) => x.tasks.getById(id)?.status === 'cancelled')).toBe(true)
    x.queue.start()
    await x.finish(next.taskIds)
    expect(x.service.detail(x.id).pages.every((page) => !detail.pages.some((previous) => previous.id === page.id))).toBe(true)
    expect(x.image).toHaveBeenCalledTimes(2)
  })

  it('uses the direct text custom prompt without leaking photos; malformed JSON is repaired only once', async () => {
    const x = await setup({ direct: true, invalidPlan: true, pageCount: 8 })
    const fetchMock = vi.fn(async () => Response.json({ choices: [{ message: { content: '{"pages":[]}' } }] }))
    vi.stubGlobal('fetch', fetchMock)
    const queued = x.service.plan(x.id, x.book.revision, 'bad-plan', false)
    await x.finish(queued.taskIds)
    expect(x.tasks.getById(queued.taskIds[0])?.status).toBe('failed')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('data:image')
    expect(x.books.getPages(x.id)).toHaveLength(0)
    expect(x.prepareCall).not.toHaveBeenCalled()
  })

  it('refuses a plan call when the locked reference file is missing, even with metadata intact', async () => {
    const x = await setup({ pageCount: 8 })
    const reference = x.assets.getById(x.books.getCharacter(x.id).referenceAssetId!)!
    unlinkSync(x.assets.resolveAbsolutePath(reference))
    expect(() => x.service.plan(x.id, x.book.revision, 'missing-reference', false)).toThrow(expect.objectContaining({ status: 422 }))
    expect(x.prepareCall).not.toHaveBeenCalled()
  })

  it('rejects changed suppliers, missing references and cross-book private asset access', async () => {
    const x = await setup({ pageCount: 8 })
    const reference = x.books.getCharacter(x.id).referenceAssetId!
    const other = x.service.create({ ...x.book.settings, protagonistName: '小云' })
    expect(() => x.service.readAsset(other.id, reference)).toThrow()
    expect(() => x.service.plan(x.id, x.book.revision, 'p', false)).not.toThrow()
    const current = x.service.book(x.id)
    x.service.consent(x.id, current.revision, { guardian: false, text: false, image: false, photo: false })
    expect(() => x.service.generateCharacter(x.id, x.service.book(x.id).revision, 'denied')).toThrow()
    expect(() => x.service.upload(other.id, other.revision, 'source', `data:image/png;base64,${PNG.toString('base64')}`, false)).toThrow('授权')
  })

  it('reuses reference verification globally for the same model config and supports create-with-consent + cover-first verify', async () => {
    const x = await setup({ pageCount: 4 })
    // Second book with the exact same image backend+model automatically inherits verified=true
    const second = x.service.create(
      { ...x.book.settings, protagonistName: '小朵', requestedPages: 4 },
      { guardian: true, text: true, image: true, photo: false },
    )
    expect(second.consent?.guardian).toBe(true)
    expect(second.consent?.text).toBe(true)
    expect(second.consent?.image).toBe(true)
    expect(x.service.detail(second.id).imageCapability.verified).toBe(true)

    // A brand-new image backend starts unverified and can verify on the cover page directly (allowFirstVerify=true)
    const freshImg = x.settings.createBackend({ kind: 'llm-image', name: '新图模型', llm: { baseUrl: 'https://fresh.example.invalid/v1', apiKey: '', model: 'fresh-img' } })
    let third = x.service.create(
      { ...x.book.settings, protagonistName: '小河', requestedPages: 4, imageBackendId: freshImg.id, imageModel: 'fresh-img' },
      { guardian: true, text: true, image: true, photo: false },
    )
    expect(x.service.detail(third.id).imageCapability.verified).toBe(false)
    const cTask = x.service.generateCharacter(third.id, third.revision, 'fresh-char')
    await x.finish(cTask.taskIds)
    third = x.service.lock(third.id, x.service.book(third.id).revision, x.books.getCharacter(third.id).referenceAssetId!)
    const pTask = x.service.plan(third.id, third.revision, 'fresh-plan', false)
    await x.finish(pTask.taskIds)
    const afterPlan = x.service.detail(third.id)
    x.service.confirmPlan(third.id, afterPlan.book.revision, afterPlan.book.planRevision)
    const cover = afterPlan.pages.find((p) => p.pageNo === 0)!
    // Without allowFirstVerify, still blocked (422)
    expect(() => x.service.generate(third.id, afterPlan.book.planRevision, 'blocked-batch', [cover.id])).toThrow(expect.objectContaining({ status: 422 }))
    // With allowFirstVerify on cover page, succeeds and marks fresh config verified globally
    const coverRun = x.service.generate(third.id, afterPlan.book.planRevision, 'cover-verify', [cover.id], false, true)
    await x.finish(coverRun.taskIds)
    expect(x.service.detail(third.id).imageCapability.verified).toBe(true)
  })
})

describe('storybook retry classification', () => {
  it('never retries authentication/validation errors and respects Retry-After for transient failures', () => {
    expect(storybookQueueError(Object.assign(new Error('sensitive body'), { status: 401 })).retryable).toBe(false)
    expect(storybookQueueError(Object.assign(new Error('network timeout'), { status: 403 })).retryable).toBe(false)
    expect(storybookQueueError(Object.assign(new Error('network body'), { retryable: false })).retryable).toBe(false)
    const limited = storybookQueueError(Object.assign(new Error('sensitive body'), { status: 429, retryAfterMs: 4000 }))
    expect(limited.retryable).toBe(true)
    expect(limited.retryAfterMs).toBe(4000)
    expect(limited.message).not.toContain('sensitive')
  })
})
