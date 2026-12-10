import { createHash } from 'node:crypto'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import type Database from 'better-sqlite3'
import {
  StorybookError, type StorybookDetail, type StorybookDisplayLanguage, type StorybookExportRecord,
  type StorybookLanguage, type StorybookOperation, type StorybookPagePatch,
  type StorybookReaderPayload, type StorybookRecord, type StorybookSort, type StorybookTaskLink,
  type StorybookViewMode,
} from '../../shared/storybook/types'
import { validateStorybookSettings, parseStoryPlan } from '../../shared/storybook/validation'
import { deriveStorybookStatus, type StorybookRepository } from '../storage/StorybookRepository'
import type { TaskRecord, TaskRepository } from '../storage/taskRepository'
import type { AssetRepository, PrivateAssetPurpose } from '../storage/assetRepository'
import type { ExportService } from '../storage/exportService'
import { resolvePrivatePath, type StoragePaths } from '../storage/paths'
import type { SettingsRepository } from '../storage/SettingsRepository'
import { QueueTaskError, type GenerationQueue, type QueueExecutionContext } from '../queue/GenerationQueue'
import type { ImageQueuePayload } from '../queue/generationHandlers'
import type { Backend } from '../imagegen/types'
import { imageReferenceCapability } from '../imagegen/referenceCapability'
import type { LlmService } from '../textgen/types'
import { generateTextWithPrompt, generateTextWithPromptDirect } from '../textgen/textGenService'
import { characterPrompt, illustrationPrompt, storybookPlanPrompt } from './StorybookPrompt'
import { sanitizeStorybookImage, type ImageDecoder } from './privateImage'
import { StorybookExportService, type StorybookExportOptions, type StorybookPdfEngine } from './StorybookExportService'
import { buildSpokenText, CustomHttpTtsProvider, parseVoiceKey, StorybookNarrationEngine } from './StorybookNarrationService'
import { buildTranslationPrompt, parseTranslationResult } from './StorybookTranslationService'

export interface StorybookPlanPayload {
  mode: 'storybook-plan'
  bookId: string
  configKey: string
}

export interface StorybookTranslationPayload {
  mode: 'storybook-translation'
  bookId: string
  pageId: string
  targetLanguage: StorybookLanguage
  protagonistAlias?: string
  configKey: string
}

export interface StorybookNarrationPayload {
  mode: 'storybook-narration'
  bookId: string
  pageId: string
  language: StorybookLanguage
  voiceKey: string
  sourceTextRevision: number
  allowRemote?: boolean
}

export interface StorybookImagePayload extends ImageQueuePayload {
  mode: 'storybook-image'
  bookId: string
  configKey: string
  referenceRequired: boolean
  referencePurpose: 'source' | 'reference' | null
  privatePurpose: 'reference' | 'illustration'
}

interface StorybookServiceDeps {
  db: Database.Database
  books: StorybookRepository
  tasks: TaskRepository
  queue: GenerationQueue
  assets: AssetRepository
  settings: SettingsRepository
  exports?: ExportService
  paths?: StoragePaths
  pdfEngine?: StorybookPdfEngine
  openLocalPath?: (absolutePath: string, target: 'file' | 'folder') => void
  narration?: StorybookNarrationEngine
  llm?: LlmService
  decodeImage?: ImageDecoder
}

export class StorybookService {
  private readonly exportService: StorybookExportService | null
  private readonly narrationEngine: StorybookNarrationEngine

  constructor(private readonly deps: StorybookServiceDeps) {
    this.exportService = deps.exports && deps.paths
      ? new StorybookExportService(deps.books, deps.assets, deps.exports, deps.paths, deps.pdfEngine, deps.openLocalPath)
      : null
    this.narrationEngine = deps.narration ?? new StorybookNarrationEngine(undefined, () =>
      deps.settings.listBackendsWithSecrets()
        .filter((b) => b.kind === 'tts' && Boolean(b.tts?.baseUrl?.trim()))
        .map((b) => new CustomHttpTtsProvider(b)),
    )
  }

  list(limit: number, offset: number, query: string, sort: StorybookSort = 'updated_desc', includeDeleted = false) {
    return this.deps.books.listBooks(limit, offset, query, sort, includeDeleted)
  }

  create(settings: unknown, initialConsent?: { guardian: boolean; text: boolean; image: boolean; photo: boolean }) {
    const book = this.deps.books.createBook(validateStorybookSettings(settings))
    if (initialConsent) {
      const textKey = initialConsent.text ? this.safeConfigKey(book, 'text') : ''
      const imageKey = initialConsent.image ? this.safeConfigKey(book, 'image') : ''
      return this.deps.books.saveConsent(book.id, book.revision, {
        guardian: initialConsent.guardian,
        text: Boolean(initialConsent.text && textKey),
        image: Boolean(initialConsent.image && imageKey),
        photo: initialConsent.photo,
        textConfigKey: textKey,
        imageConfigKey: imageKey,
      })
    }
    return book
  }

  book(id: string, revision?: number): StorybookRecord {
    const book = this.deps.books.getBook(id)
    if (!book) throw new StorybookError('童话书不存在或已删除', 404)
    if (revision !== undefined && book.revision !== revision) throw new StorybookError('作品已发生变化，请刷新后重试', 409, 'storybook_conflict')
    return book
  }

  detail(id: string): StorybookDetail {
    this.reconcile()
    const book = this.book(id)
    const pages = this.deps.books.getPages(id).map((page) => {
      if (page.imageAssetId && !this.readableAsset(id, page.imageAssetId)) return { ...page, imageStatus: 'failed' as const, lastError: '图片素材已丢失，请重新生成' }
      return page
    })
    const tasks = this.deps.books.listTaskLinks(id).flatMap((link) => {
      const task = this.deps.tasks.getById(link.taskId)
      return task ? [{ id: task.id, operation: link.operation, pageId: link.pageId, status: task.status, attempt: task.attempt, retryCount: task.retryCount, errorMessage: task.errorMessage, createdAt: task.createdAt }] : []
    })
    const active = tasks.filter((task) => ['queued', 'running', 'paused'].includes(task.status)).length
    return {
      book, character: this.deps.books.getCharacter(id), pages, tasks,
      progress: {
        total: pages.length || (book.settings.requestedPages + 1),
        success: pages.filter((page) => page.imageStatus === 'success' && page.imageAssetId).length,
        failed: pages.filter((page) => page.imageStatus === 'failed').length,
        active,
        stale: pages.filter((page) => page.imageStatus === 'stale').length,
      },
      imageCapability: this.capability(book),
      derivedStatus: deriveStorybookStatus(book, pages, active),
      exports: this.deps.books.listExports(id),
      translations: this.deps.books.listTranslations(id),
      audio: this.deps.books.listAudio(id),
      readerProgress: this.deps.books.getReaderProgress(id),
    }
  }

  update(id: string, revision: number, settings: unknown) {
    const book = this.deps.books.updateBook(id, revision, validateStorybookSettings(settings))
    this.cancelObsolete(id)
    return book
  }

  consent(id: string, revision: number, input: { guardian: boolean; text: boolean; image: boolean; photo: boolean }) {
    const book = this.book(id, revision)
    const updated = this.deps.books.saveConsent(id, revision, {
      ...input,
      textConfigKey: input.text ? this.configKey(book, 'text') : '',
      imageConfigKey: input.image ? this.configKey(book, 'image') : '',
    })
    for (const link of this.deps.books.listTaskLinks(id)) {
      if ((link.operation === 'plan' && !input.text) || (link.operation !== 'plan' && !input.image) || (!input.photo && (this.deps.tasks.getById(link.taskId)?.queuePayload as unknown as StorybookImagePayload)?.referencePurpose === 'source')) this.deps.queue.cancel(link.taskId)
    }
    this.cancelObsolete(id)
    return updated
  }

  upload(id: string, revision: number, purpose: 'source' | 'reference', dataUrl: unknown, guardian: boolean) {
    this.book(id, revision)
    if (!guardian) throw new StorybookError('请先确认监护人身份或合法使用授权', 403)
    if (this.deps.books.getCharacter(id).lockedAt) throw new StorybookError('请先解锁角色后再更换图片', 409)
    const image = sanitizeStorybookImage(dataUrl, this.deps.decodeImage)
    const asset = this.deps.assets.save({ ...image, kind: 'image', name: `storybook-${purpose}.png`, privateBookId: id, privatePurpose: purpose })
    try {
      const book = this.deps.books.saveCharacter(id, revision, purpose === 'source' ? { sourceAssetId: asset.id } : { referenceAssetId: asset.id })
      this.cancelObsolete(id)
      return book
    } catch (error) {
      this.deps.assets.hardDelete(asset.id)
      throw error
    }
  }

  removeSource(id: string, revision: number) {
    this.book(id, revision)
    const source = this.deps.books.getCharacter(id).sourceAssetId
    const dependent = this.deps.books.listTaskLinks(id).some((link) => {
      const task = this.deps.tasks.getById(link.taskId)
      return task && (['queued', 'running', 'paused'].includes(task.status) || this.deps.queue.isExecuting(task.id)) && JSON.stringify(task.queuePayload).includes(source ?? '\u0000')
    })
    if (dependent) throw new StorybookError('仍有任务使用原照，请先取消并等待任务结束', 409)
    return this.deps.books.transaction(() => {
      const book = this.deps.books.saveCharacter(id, revision, { sourceAssetId: null })
      if (source) {
        for (const link of this.deps.books.listTaskLinks(id)) {
          const task = this.deps.tasks.getById(link.taskId)
          if (task && JSON.stringify(task.queuePayload).includes(source)) this.deps.db.prepare('UPDATE tasks SET queue_payload_json = NULL WHERE id = ?').run(task.id)
        }
        if (!this.deps.assets.hardDelete(source)) throw new StorybookError('原照仍被引用或文件删除失败，请解除引用后重试', 409)
      }
      return book
    })
  }

  lock(id: string, revision: number, assetId: string) {
    this.requireAsset(id, assetId, 'reference')
    const book = this.deps.books.lockCharacter(id, revision, assetId)
    this.cancelObsolete(id)
    return book
  }

  unlock(id: string, revision: number) {
    const book = this.deps.books.unlockCharacter(id, revision)
    this.cancelObsolete(id)
    return book
  }

  generateCharacter(id: string, revision: number, requestId: string, verify = false) {
    const existing = this.existing(id, 'character', requestId)
    if (existing.length) return { taskIds: existing }
    const book = this.book(id, revision)
    const character = this.deps.books.getCharacter(id)
    if (character.lockedAt) throw new StorybookError('请先解锁角色再生成或验证', 409)
    this.requireConsent(book, 'image')
    const reference = verify ? character.referenceAssetId : character.sourceAssetId
    const purpose = verify ? 'reference' : 'source'
    if (verify && !reference) throw new StorybookError('请先生成或上传角色图', 409)
    if (reference) {
      this.requireAsset(id, reference, purpose)
      if (!this.capability(book).supported) throw new StorybookError('所选配置不支持参考图，请更换模型或工作流', 422)
      if (purpose === 'source' && (!book.consent?.guardian || !book.consent.photo)) throw new StorybookError('未同意向当前图片供应商发送原照', 403)
    }
    const result = this.enqueue(book, 'character', requestId, undefined, {
      mode: 'storybook-image', bookId: id, backendId: book.settings.imageBackendId,
      configKey: this.configKey(book, 'image'), referenceRequired: Boolean(reference), referencePurpose: reference ? purpose : null,
      privatePurpose: 'reference', requests: [{ prompt: characterPrompt(book), count: 1, model: this.imageModel(book), referenceAssetIds: reference ? [reference] : [] }],
    })
    this.deps.queue.notify()
    return { taskIds: [result] }
  }

  plan(id: string, revision: number, requestId: string, replaceExisting: boolean) {
    const existing = this.existing(id, 'plan', requestId)
    if (existing.length) return { taskIds: existing }
    const book = this.book(id, revision)
    this.requireConsent(book, 'text')
    const character = this.deps.books.getCharacter(id)
    if (character.referenceAssetId) this.requireAsset(id, character.referenceAssetId, 'reference')
    if (book.planRevision && !replaceExisting) throw new StorybookError('重新规划将替换现有分镜，请明确确认覆盖', 409)
    const taskId = this.enqueue(book, 'plan', requestId, undefined, { mode: 'storybook-plan', bookId: id, configKey: this.configKey(book, 'text') })
    this.cancelObsolete(id)
    this.deps.queue.notify()
    return { taskIds: [taskId] }
  }

  confirmPlan(id: string, revision: number, planRevision: number) {
    return this.deps.books.confirmPlan(id, revision, planRevision)
  }

  prompt(id: string, pageId: string, revision: number, prompt: string) {
    const book = this.deps.books.updatePagePrompt(id, pageId, revision, prompt)
    this.cancelObsolete(id)
    return book
  }

  updatePage(id: string, pageId: string, revision: number, patch: StorybookPagePatch) {
    const book = this.deps.books.updatePage(id, pageId, revision, patch)
    this.cancelObsolete(id)
    return book
  }

  listPageRevisions(id: string, pageId: string) {
    return this.deps.books.listPageRevisions(id, pageId)
  }

  restorePageRevision(id: string, pageId: string, revisionNo: number, revision: number) {
    const book = this.deps.books.restorePageRevision(id, pageId, revisionNo, revision)
    this.cancelObsolete(id)
    return book
  }

  reorderPages(id: string, orderedPageIds: string[], revision: number) {
    return this.deps.books.reorderPages(id, orderedPageIds, revision)
  }

  insertPage(id: string, revision: number, input: { afterPageId?: string | null; title?: string; text?: string; visualBrief?: string; prompt?: string }) {
    return this.deps.books.insertPage(id, revision, input)
  }

  deletePage(id: string, pageId: string, revision: number) {
    this.book(id, revision)
    this.deps.books.getPage(id, pageId)
    for (const link of this.deps.books.listTaskLinks(id)) {
      if (link.pageId === pageId) this.deps.queue.cancel(link.taskId)
    }
    return this.deps.books.deletePage(id, pageId, revision)
  }

  duplicate(id: string) {
    this.book(id)
    const clonedAssetIds: string[] = []
    try {
      return this.deps.books.duplicateBook(id, (assetId: string, newBookId: string, purpose: PrivateAssetPurpose) => {
        const original = this.deps.assets.getById(assetId)
        if (!original || original.deletedAt || original.privateBookId !== id) return null
        try {
          const abs = this.deps.assets.resolveAbsolutePath(original)
          if (!existsSync(abs)) return null
          const copy = this.deps.assets.save({
            kind: original.kind,
            name: original.name,
            mimeType: original.mimeType,
            data: readFileSync(abs),
            width: original.width,
            height: original.height,
            privateBookId: newBookId,
            privatePurpose: purpose,
          })
          clonedAssetIds.push(copy.id)
          return copy.id
        } catch {
          return null
        }
      })
    } catch (error) {
      for (const clonedId of clonedAssetIds) {
        try { this.deps.assets.hardDelete(clonedId) } catch { /* ignore */ }
      }
      throw error
    }
  }

  restore(id: string) {
    return this.deps.books.restoreBook(id)
  }

  purge(id: string, confirmBookId: string) {
    if (confirmBookId !== id) throw new StorybookError('请确认要永久删除的作品 ID', 400, 'storybook_purge_confirm')
    const book = this.deps.books.getBook(id, true)
    if (!book) throw new StorybookError('童话书不存在', 404)
    if (this.exportService?.isExporting(id)) {
      throw new StorybookError('该作品正在导出，请等待导出完成后再永久删除', 409, 'storybook_export_in_progress')
    }
    const links = this.deps.books.listTaskLinks(id)
    for (const link of links) {
      if (this.deps.queue.isExecuting(link.taskId)) {
        this.deps.queue.cancel(link.taskId)
        throw new StorybookError('仍有任务正在执行，已尝试取消，请等待任务停止后再永久删除', 409, 'storybook_tasks_executing')
      }
      this.deps.queue.cancel(link.taskId)
    }
    const { privateAssetIds, exportRelativePaths } = this.deps.books.purgeBook(id)
    let deletedAssets = 0
    let retainedSharedAssets = 0
    for (const assetId of privateAssetIds) {
      if (this.deps.assets.hardDelete(assetId)) deletedAssets++
      else retainedSharedAssets++
    }
    let deletedExports = 0
    if (this.deps.paths) {
      for (const rel of exportRelativePaths) {
        try {
          const abs = resolvePrivatePath(this.deps.paths.root, rel)
          if (existsSync(abs)) { unlinkSync(abs); deletedExports++ }
        } catch { /* ignore */ }
      }
    }
    return { ok: true, deletedAssets, retainedSharedAssets, deletedExports }
  }

  async exportBook(
    id: string,
    options: StorybookExportOptions & { bilingualMode?: 'source' | 'en-US' | 'bilingual'; includeAudio?: boolean },
  ): Promise<StorybookExportRecord> {
    if (!this.exportService) throw new StorybookError('导出服务未初始化', 500, 'storybook_export_unavailable')
    const bilingualMode = options.bilingualMode ?? 'source'
    const includeAudio = options.includeAudio === true
    let bilingual = options.bilingual
    if (!bilingual && (bilingualMode !== 'source' || includeAudio)) {
      const pages = this.deps.books.getPages(id)
      const translations = new Map<string, { title: string; text: string }>()
      for (const tr of this.deps.books.listTranslations(id)) {
        const page = pages.find((p) => p.id === tr.pageId)
        if (page && tr.language === 'en-US' && tr.status === 'success' && tr.sourceTextRevision === page.textRevision) {
          translations.set(tr.pageId, { title: tr.title, text: tr.text })
        }
      }
      const audioByPage = new Map<string, Array<{ language: string; mimeType: string; data: Buffer; durationMs: number }>>()
      if (includeAudio) {
        for (const row of this.deps.books.listAudio(id)) {
          if (row.status !== 'success' || !row.audioAssetId) continue
          const page = pages.find((p) => p.id === row.pageId)
          if (!page) continue
          // Only export audio matching current non-stale text revision.
          const expectedRev = row.language === 'zh-CN'
            ? page.textRevision
            : (this.deps.books.getTranslation(page.id, row.language)?.translationRevision ?? -1)
          if (row.sourceTextRevision !== expectedRev) continue
          const asset = this.deps.assets.getById(row.audioAssetId)
          if (!asset || asset.deletedAt || asset.privateBookId !== id || asset.privatePurpose !== 'audio') continue
          try {
            const abs = this.deps.assets.resolveAbsolutePath(asset)
            if (!existsSync(abs)) continue
            const list = audioByPage.get(page.id) ?? []
            // Keep latest matching audio per language for each page.
            if (!list.some((item) => item.language === row.language)) {
              list.push({ language: row.language, mimeType: asset.mimeType, data: readFileSync(abs), durationMs: row.durationMs })
              audioByPage.set(page.id, list)
            }
          } catch { /* skip unreadable audio */ }
        }
      }
      bilingual = { mode: bilingualMode, translations, audioByPage }
    }
    return this.exportService.exportBook(id, { ...options, bilingual })
  }

  listExports(id: string): StorybookExportRecord[] {
    return this.deps.books.listExports(id)
  }

  downloadExport(exportId: string) {
    if (!this.exportService) throw new StorybookError('导出服务未初始化', 500, 'storybook_export_unavailable')
    return this.exportService.readExportFile(exportId)
  }

  openExport(exportId: string, target: 'file' | 'folder') {
    if (!this.exportService) throw new StorybookError('导出服务未初始化', 500, 'storybook_export_unavailable')
    return this.exportService.openExportFile(exportId, target)
  }

  // ---- P2: TTS, Bilingual Translation & Reader ----

  listTtsEngines() {
    return this.narrationEngine.listEngines()
  }

  async previewTts(input: { text: string; language: StorybookLanguage; voiceKey: string }) {
    const trimmed = input.text.trim()
    if (!trimmed || trimmed.length > 300) throw new StorybookError('试听文本须为 1–300 字符')
    const startedAt = Date.now()
    const logTask = this.deps.tasks.start({
      kind: 'audio',
      modelId: input.voiceKey,
      input: {
        mode: 'tts-preview',
        language: input.language,
        voiceKey: input.voiceKey,
        spokenText: trimmed,
      },
    })
    try {
      const result = await this.narrationEngine.synthesizeByVoiceKey({
        text: trimmed,
        language: input.language,
        voiceKey: input.voiceKey,
      })
      const elapsedMs = Date.now() - startedAt
      this.deps.tasks.markSuccess(logTask.id, {
        audio: {
          language: input.language,
          voiceKey: input.voiceKey,
          durationMs: result.durationMs,
          mimeType: result.mimeType,
          bytes: result.data.byteLength,
          isLocal: result.isLocal,
          spokenText: trimmed,
        },
        elapsedMs,
      })
      return {
        mimeType: result.mimeType,
        durationMs: result.durationMs,
        isLocal: result.isLocal,
        dataUrl: `data:${result.mimeType};base64,${result.data.toString('base64')}`,
      }
    } catch (error) {
      const elapsedMs = Date.now() - startedAt
      const code = error instanceof StorybookError ? error.code : 'storybook_tts_preview_failed'
      const msg = error instanceof Error ? error.message : '语音试听失败'
      this.deps.tasks.markFailed(logTask.id, code, msg, { elapsedMs })
      throw error
    }
  }

  translate(
    id: string,
    input: {
      pageIds?: string[]
      targetLanguage: StorybookLanguage
      protagonistAlias?: string
      clientRequestId: string
      force?: boolean
    },
  ) {
    const existing = this.existing(id, 'translation', input.clientRequestId)
    if (existing.length) return { taskIds: existing, accepted: existing.length, skipped: 0 }
    const book = this.book(id)
    this.requireConsent(book, 'text')
    const pages = input.pageIds
      ? [...new Set(input.pageIds)].map((pid) => this.deps.books.getPage(id, pid))
      : this.deps.books.getPages(id)
    if (!pages.length || pages.length > 41) throw new StorybookError('单批翻译须为 1–41 页')
    const configKey = this.configKey(book, 'text')
    let skipped = 0
    const taskIds = this.deps.books.transaction(() => pages.flatMap((page) => {
      const current = this.deps.books.getTranslation(page.id, input.targetLanguage)
      if (!input.force && current?.status === 'success' && current.sourceTextRevision === page.textRevision) {
        skipped++
        return []
      }
      if (this.activeLink(id, 'translation', page.id)) {
        skipped++
        return []
      }
      const reservation = this.deps.books.reserveTarget(book.id, 'translation', page.id)
      const payload: StorybookTranslationPayload = {
        mode: 'storybook-translation',
        bookId: id,
        pageId: page.id,
        targetLanguage: input.targetLanguage,
        ...(input.protagonistAlias?.trim() ? { protagonistAlias: input.protagonistAlias.trim() } : {}),
        configKey,
      }
      const task = this.deps.tasks.enqueue({
        kind: 'text',
        maxAttempts: 3,
        clientRequestId: `storybook:${id}:translation:${input.clientRequestId}:${page.id}:${input.targetLanguage}`,
        modelId: book.settings.textModel,
        input: {
          origin: {
            kind: 'storybook',
            id: book.id,
            label: `专属童话书 · 翻译第 ${page.pageNo} 页`,
            state: { operation: 'translation', pageId: page.id, targetVersion: reservation.targetVersion, language: input.targetLanguage },
          },
        },
        queuePayload: payload as unknown as Record<string, unknown>,
      })
      this.deps.books.markTranslationQueued(page.id, input.targetLanguage, page.textRevision, task.id)
      this.deps.books.linkTask({ ...reservation, taskId: task.id, bookId: id, operation: 'translation', pageId: page.id })
      return [task.id]
    }))
    this.deps.queue.notify()
    return { taskIds, accepted: taskIds.length, skipped }
  }

  updateTranslation(
    id: string,
    pageId: string,
    language: StorybookLanguage,
    expectedRevision: number,
    patch: { title: string; text: string },
  ) {
    return this.deps.books.updateTranslation(id, pageId, language, expectedRevision, patch)
  }

  async narrate(
    id: string,
    input: {
      pageIds?: string[]
      language: StorybookLanguage
      voiceKey: string
      clientRequestId: string
      allowRemote?: boolean
      force?: boolean
    },
  ) {
    const existing = this.existing(id, 'narration', input.clientRequestId)
    if (existing.length) return { taskIds: existing, accepted: existing.length, skipped: 0 }
    const book = this.book(id)
    const { providerId, voiceId } = parseVoiceKey(input.voiceKey)
    const provider = this.narrationEngine.getProvider(providerId)
    if (!provider.isLocal && !input.allowRemote) {
      throw new StorybookError('所选语音引擎为远程网络服务，请确认同意将故事正文发送至该语音服务，或改用本地离线语音', 403, 'storybook_tts_remote_consent')
    }
    const voices = await provider.listVoices()
    const matchedVoice = voices.find((v) => v.id === voiceId)
    if (!matchedVoice) throw new StorybookError('所选音色不存在或未安装', 422)
    if (matchedVoice.language !== input.language) {
      throw new StorybookError(`所选音色语言（${matchedVoice.language}）与朗读语言（${input.language}）不匹配，禁止混用跨语言音色`, 422, 'storybook_tts_language_mismatch')
    }

    const pages = input.pageIds
      ? [...new Set(input.pageIds)].map((pid) => this.deps.books.getPage(id, pid))
      : this.deps.books.getPages(id)
    if (!pages.length || pages.length > 41) throw new StorybookError('单批朗读须为 1–41 页')

    let skipped = 0
    const taskIds = this.deps.books.transaction(() => pages.flatMap((page) => {
      let sourceRev = page.textRevision
      if (input.language === 'en-US') {
        const tr = this.deps.books.getTranslation(page.id, 'en-US')
        if (!tr || tr.status !== 'success' || !tr.text.trim()) {
          throw new StorybookError(`第 ${page.pageNo} 页尚未完成英文翻译，请先翻译再生成英文朗读`, 422)
        }
        sourceRev = tr.translationRevision
      }
      const cached = this.deps.books.getAudio(page.id, input.language, input.voiceKey)
      if (!input.force && cached?.status === 'success' && cached.sourceTextRevision === sourceRev && cached.audioAssetId && this.readableAsset(id, cached.audioAssetId)) {
        skipped++
        return []
      }
      if (cached && ['queued', 'running', 'paused'].includes(cached.status) && cached.taskId && this.deps.tasks.getById(cached.taskId)?.status !== 'failed') {
        skipped++
        return []
      }
      const payload: StorybookNarrationPayload = {
        mode: 'storybook-narration',
        bookId: id,
        pageId: page.id,
        language: input.language,
        voiceKey: input.voiceKey,
        sourceTextRevision: sourceRev,
        allowRemote: input.allowRemote === true,
      }
      const task = this.deps.tasks.enqueue({
        kind: 'audio',
        maxAttempts: 3,
        clientRequestId: `storybook:${id}:narration:${input.clientRequestId}:${page.id}:${input.language}:${input.voiceKey}`,
        modelId: input.voiceKey,
        input: {
          origin: {
            kind: 'storybook',
            id: book.id,
            label: `专属童话书 · 朗读第 ${page.pageNo} 页 (${input.language})`,
            state: { operation: 'narration', pageId: page.id, targetVersion: sourceRev, language: input.language, voiceKey: input.voiceKey },
          },
        },
        queuePayload: payload as unknown as Record<string, unknown>,
      })
      this.deps.books.markAudioQueued(page.id, input.language, input.voiceKey, sourceRev, task.id)
      const character = this.deps.books.getCharacter(id)
      this.deps.books.linkTask({
        taskId: task.id,
        bookId: id,
        pageId: page.id,
        characterId: character.id,
        operation: 'narration',
        inputRevision: book.revision,
        targetVersion: sourceRev,
        planRevision: book.planRevision,
        characterVersion: character.referenceVersion,
      })
      return [task.id]
    }))
    this.deps.queue.notify()
    return { taskIds, accepted: taskIds.length, skipped }
  }

  async executeTranslation(task: TaskRecord, context: QueueExecutionContext): Promise<Record<string, unknown>> {
    try {
      const link = this.requireCurrentTask(task)
      const book = this.book(link.bookId)
      this.requireConsent(book, 'text')
      const payload = task.queuePayload as unknown as StorybookTranslationPayload
      if (payload.configKey !== this.configKey(book, 'text')) throw new StorybookError('文字供应商配置已变化，请重新确认', 409)
      const page = this.deps.books.getPage(book.id, payload.pageId)
      const backend = this.backend(book, 'text')
      const model = book.settings.textModel || backend.text?.model || ''
      if (!model) throw new StorybookError('请选择文字模型', 422)
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(120_000)])
      const call = async (repair?: string) => {
        const prompts = buildTranslationPrompt(book, page, payload.targetLanguage, payload.protagonistAlias, repair)
        if (backend.text?.baseUrl) return generateTextWithPromptDirect({ baseUrl: backend.text.baseUrl, apiKey: backend.text.apiKey ?? '', model }, prompts, { signal })
        if (!this.deps.llm?.prepareCall || !backend.text?.provider) throw new StorybookError('Harness 文字模型尚未配置', 422)
        return generateTextWithPrompt(this.deps.llm, { ...prompts, provider: backend.text.provider, model }, { signal })
      }
      let output = await call()
      let translated
      try {
        translated = parseTranslationResult(output.text, page.id, payload.targetLanguage)
      } catch {
        signal.throwIfAborted()
        output = await call(output.text)
        translated = parseTranslationResult(output.text, page.id, payload.targetLanguage)
      }
      signal.throwIfAborted()
      return {
        translation: { ...translated, language: payload.targetLanguage },
        usage: output.usage,
      }
    } catch (error) {
      throw storybookQueueError(error)
    }
  }

  async executeNarration(task: TaskRecord, context: QueueExecutionContext): Promise<Record<string, unknown>> {
    try {
      const link = this.requireCurrentTask(task)
      const book = this.book(link.bookId)
      const payload = task.queuePayload as unknown as StorybookNarrationPayload
      const page = this.deps.books.getPage(book.id, payload.pageId)
      let spokenText = buildSpokenText(page.title, page.text, 'zh-CN')
      if (payload.language === 'en-US') {
        const tr = this.deps.books.getTranslation(page.id, 'en-US')
        if (!tr || tr.status !== 'success' || tr.translationRevision !== payload.sourceTextRevision) {
          throw new StorybookError('英文译文已变化或不可用，请重新生成朗读', 409, 'storybook_stale')
        }
        spokenText = buildSpokenText(tr.title, tr.text, 'en-US')
      } else if (page.textRevision !== payload.sourceTextRevision) {
        throw new StorybookError('页面正文已更新，旧朗读任务已过期', 409, 'storybook_stale')
      }
      const { providerId } = parseVoiceKey(payload.voiceKey)
      const provider = this.narrationEngine.getProvider(providerId)
      if (!provider.isLocal && !payload.allowRemote) {
        throw new StorybookError('未确认远程语音服务数据处理授权', 403, 'storybook_tts_remote_consent')
      }
      const startedAt = Date.now()
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(180_000)])
      const synth = await this.narrationEngine.synthesizeByVoiceKey({
        text: spokenText,
        language: payload.language,
        voiceKey: payload.voiceKey,
        signal,
      })
      signal.throwIfAborted()
      const asset = this.deps.assets.save({
        kind: 'file',
        name: `storybook-p${page.pageNo}-${payload.language}${synth.mimeType.includes('wav') ? '.wav' : '.mp3'}`,
        mimeType: synth.mimeType,
        data: synth.data,
        privateBookId: book.id,
        privatePurpose: 'audio',
      })
      return {
        audio: {
          assetId: asset.id,
          language: payload.language,
          voiceKey: payload.voiceKey,
          durationMs: synth.durationMs,
          mimeType: synth.mimeType,
          bytes: synth.data.byteLength,
          isLocal: provider.isLocal,
          pageNo: page.pageNo,
          spokenText,
        },
        elapsedMs: Date.now() - startedAt,
      }
    } catch (error) {
      throw storybookQueueError(error)
    }
  }

  readerPayload(id: string): StorybookReaderPayload {
    this.reconcile()
    const book = this.book(id)
    return {
      book,
      pages: this.deps.books.getPages(id),
      translations: this.deps.books.listTranslations(id),
      audio: this.deps.books.listAudio(id),
      progress: this.deps.books.getReaderProgress(id),
    }
  }

  saveReaderProgress(id: string, input: { pageNo: number; language: StorybookDisplayLanguage; mode: StorybookViewMode }) {
    return this.deps.books.saveReaderProgress(id, input)
  }

  generate(id: string, planRevision: number, requestId: string, pageIds?: string[], force = false, allowFirstVerify = false) {
    const existing = this.existing(id, 'illustration', requestId)
    if (existing.length) return { taskIds: existing, accepted: existing.length, skipped: 0 }
    const book = this.book(id)
    if (!planRevision || planRevision !== book.planRevision || planRevision !== book.confirmedPlanRevision) throw new StorybookError('请先审核并确认当前分镜', 409)
    this.requireConsent(book, 'image')
    const character = this.deps.books.getCharacter(id)
    if (!character.lockedAt || !character.referenceAssetId) throw new StorybookError('请先确认锁定角色', 409)
    this.requireAsset(id, character.referenceAssetId, 'reference')
    const pages = pageIds ? [...new Set(pageIds)].map((pageId) => this.deps.books.getPage(id, pageId)) : this.deps.books.getPages(id)
    if (!pages.length || pages.length > 21) throw new StorybookError('单批须为 1–21 页')
    const reference = book.settings.consistency === 'reference' ? character.referenceAssetId : null
    if (reference) {
      this.requireAsset(id, reference, 'reference')
      const capability = this.capability(book)
      const isCoverFirstVerify = allowFirstVerify && capability.supported && pages.length === 1 && pages[0].pageNo === 0
      if (!capability.supported || (!capability.verified && !isCoverFirstVerify)) {
        throw new StorybookError('当前配置尚未通过图生图验证，请先用封面验证参考图能力，或明确选择低一致性模式', 422)
      }
    }
    let skipped = 0
    const taskIds = this.deps.books.transaction(() => pages.flatMap((page) => {
      const active = this.activeLink(id, 'illustration', page.id)
      if (active || (!force && page.imageStatus === 'success' && page.imageAssetId && this.readableAsset(id, page.imageAssetId))) { skipped++; return [] }
      return [this.enqueue(book, 'illustration', requestId, page.id, {
        mode: 'storybook-image', bookId: id, backendId: book.settings.imageBackendId,
        configKey: this.configKey(book, 'image'), referenceRequired: Boolean(reference), referencePurpose: reference ? 'reference' : null,
        privatePurpose: 'illustration', requests: [{ prompt: illustrationPrompt(book, character, page), count: 1, model: this.imageModel(book), referenceAssetIds: reference ? [reference] : [] }],
      })]
    }))
    this.deps.queue.notify()
    return { taskIds, accepted: taskIds.length, skipped }
  }

  regenerate(id: string, pageId: string, revision: number, requestId: string) {
    const existing = this.existing(id, 'illustration', requestId)
    if (existing.length) return { taskIds: existing }
    const book = this.book(id, revision)
    return this.generate(id, book.planRevision, requestId, [pageId], true)
  }

  control(id: string, action: 'pause' | 'resume' | 'cancel' | 'retry', pageId?: string) {
    this.book(id)
    if (pageId) this.deps.books.getPage(id, pageId)
    let changed = 0
    for (const link of this.deps.books.listTaskLinks(id)) {
      if (pageId && link.pageId !== pageId) continue
      if (action !== 'cancel' && !this.deps.books.isTaskCurrent(link)) continue
      const task = this.deps.tasks.getById(link.taskId)
      if (!task) continue
      if (action === 'retry' && task.status === 'failed') {
        if (link.operation === 'plan' || link.operation === 'translation') this.requireConsent(this.book(id), 'text')
        else if (link.operation === 'character' || link.operation === 'illustration') this.requireConsent(this.book(id), 'image')
        this.deps.books.transaction(() => {
          if (this.deps.tasks.retry(task.id)) {
            this.deps.db.prepare('UPDATE storybook_task_links SET applied_at = NULL WHERE task_id = ?').run(task.id)
            changed++
          }
        })
      } else if (action !== 'retry' && this.deps.queue[action](task.id)) changed++
    }
    this.reconcile()
    this.deps.queue.notify()
    return { changed }
  }

  delete(id: string, revision: number) {
    this.deps.books.softDelete(id, revision)
    for (const link of this.deps.books.listTaskLinks(id)) this.deps.queue.cancel(link.taskId)
    return { ok: true }
  }

  readAsset(id: string, assetId: string) {
    this.book(id)
    const asset = this.deps.assets.getById(assetId)
    if (!asset || asset.deletedAt || asset.privateBookId !== id || !['image', 'file'].includes(asset.kind) || !this.readableAsset(id, assetId)) {
      throw new StorybookError('私有素材丢失、不可读或不属于当前作品', 422, 'storybook_asset_missing')
    }
    return { data: readFileSync(this.deps.assets.resolveAbsolutePath(asset)), mimeType: asset.mimeType }
  }

  validateImageTask(task: TaskRecord): StorybookImagePayload {
    const payload = task.queuePayload as unknown as StorybookImagePayload
    const link = this.requireCurrentTask(task)
    const book = this.book(link.bookId)
    this.requireConsent(book, 'image')
    if (payload.configKey !== this.configKey(book, 'image')) throw new StorybookError('图片供应商配置已变化，请重新确认后创建任务', 409)
    if (payload.referencePurpose === 'source' && (!book.consent?.photo || !book.consent.guardian)) throw new StorybookError('原照外传尚未获授权', 403)
    for (const request of payload.requests) {
      if (payload.referenceRequired && request.referenceAssetIds?.length !== 1) throw new StorybookError('缺少必需参考图', 422)
      for (const ref of request.referenceAssetIds ?? []) this.requireAsset(book.id, ref, payload.referencePurpose ?? undefined)
    }
    return payload
  }

  async executePlan(task: TaskRecord, context: QueueExecutionContext): Promise<Record<string, unknown>> {
    try {
      const link = this.requireCurrentTask(task)
      const book = this.book(link.bookId)
      this.requireConsent(book, 'text')
      const payload = task.queuePayload as unknown as StorybookPlanPayload
      if (payload.configKey !== this.configKey(book, 'text')) throw new StorybookError('文字供应商配置已变化，请重新确认', 409)
      const character = this.deps.books.getCharacter(book.id)
      if (!character.referenceAssetId) throw new StorybookError('锁定角色图已丢失，请重新确认角色', 422)
      this.requireAsset(book.id, character.referenceAssetId, 'reference')
      const backend = this.backend(book, 'text')
      const model = book.settings.textModel || backend.text?.model || ''
      if (!model) throw new StorybookError('请选择文字模型', 422)
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(180_000)])
      const call = async (repair?: string) => {
        const prompts = storybookPlanPrompt(book, character, repair)
        if (backend.text?.baseUrl) return generateTextWithPromptDirect({ baseUrl: backend.text.baseUrl, apiKey: backend.text.apiKey ?? '', model }, prompts, { signal })
        if (!this.deps.llm?.prepareCall || !backend.text?.provider) throw new StorybookError('Harness 文字模型尚未配置', 422)
        return generateTextWithPrompt(this.deps.llm, { ...prompts, provider: backend.text.provider, model }, { signal })
      }
      let output = await call()
      let plan
      try { plan = parseStoryPlan(output.text, book.settings.requestedPages) } catch {
        signal.throwIfAborted()
        output = await call(output.text)
        try { plan = parseStoryPlan(output.text, book.settings.requestedPages) } catch { throw new StorybookError('模型分镜格式不合法，已修复一次，原分镜未修改；请换模型或重试', 422) }
      }
      signal.throwIfAborted()
      if (!plan) throw new StorybookError('模型未返回合法分镜，原分镜未修改', 422)
      return { plan, usage: output.usage }
    } catch (error) { throw storybookQueueError(error) }
  }

  reconcile() {
    this.deps.books.reconcilePendingTasks()
    this.deps.db.prepare(`UPDATE tasks SET result_json = json_remove(result_json, '$.plan'), queue_payload_json = NULL
      WHERE id IN (SELECT task_id FROM storybook_task_links WHERE operation = 'plan' AND applied_at IS NOT NULL)
      AND status = 'success'`).run()
  }

  private requireCurrentTask(task: TaskRecord) {
    const link = this.deps.books.getTaskLink(task.id)
    if (!link || !this.deps.books.isTaskCurrent(link)) throw new StorybookError('任务目标版本已失效，不再请求模型', 409, 'storybook_stale')
    return link
  }

  private requireAsset(id: string, assetId: string, purpose?: 'source' | 'reference' | 'illustration') {
    const asset = this.deps.assets.getById(assetId)
    if (!asset || asset.deletedAt || asset.kind !== 'image' || asset.privateBookId !== id || (purpose && asset.privatePurpose !== purpose) || !this.readableAsset(id, assetId)) throw new StorybookError('参考素材丢失、不可读或不属于当前作品', 422, 'storybook_asset_missing')
    return asset
  }

  private readableAsset(id: string, assetId: string) {
    const asset = this.deps.assets.getById(assetId)
    if (!asset || asset.deletedAt || asset.privateBookId !== id) return false
    try { return existsSync(this.deps.assets.resolveAbsolutePath(asset)) } catch { return false }
  }

  private backend(book: StorybookRecord, kind: 'text' | 'image'): Backend {
    const id = kind === 'text' ? book.settings.textBackendId : book.settings.imageBackendId
    const backend = this.deps.settings.listBackendsWithSecrets().find((item) => item.id === id)
    if (!backend || (kind === 'text' ? backend.kind !== 'llm-text' : !['llm-image', 'comfyui'].includes(backend.kind))) throw new StorybookError(`请在设置中心配置并选择${kind === 'text' ? '文字' : '图片'}后端`, 422)
    return backend
  }

  private safeConfigKey(book: StorybookRecord, kind: 'text' | 'image'): string {
    try { return this.configKey(book, kind) } catch { return '' }
  }

  private configKey(book: StorybookRecord, kind: 'text' | 'image') {
    const backend = this.backend(book, kind)
    return createHash('sha256').update(JSON.stringify({ backend: this.deps.settings.getBackend(backend.id), model: kind === 'text' ? book.settings.textModel : book.settings.imageModel })).digest('hex')
  }

  private imageModel(book: StorybookRecord) {
    return this.backend(book, 'image').kind === 'comfyui' ? undefined : book.settings.imageModel || this.backend(book, 'image').llm?.model
  }

  private requireConsent(book: StorybookRecord, kind: 'text' | 'image') {
    const key = this.configKey(book, kind)
    if (!book.consent?.[kind] || book.consent[kind === 'text' ? 'textConfigKey' : 'imageConfigKey'] !== key) throw new StorybookError('请先确认当前供应商的数据处理范围；模型或配置变更后须重新确认', 403, 'storybook_consent_required')
  }

  private capability(book: StorybookRecord) {
    try {
      const capability = imageReferenceCapability(this.backend(book, 'image'))
      const configKey = this.configKey(book, 'image')
      // Reuse verified status globally across books sharing the exact same image backend + model configKey.
      const verified = this.deps.books.listTaskLinks().some((link) => {
        const task = this.deps.tasks.getById(link.taskId)
        return task?.status === 'success' && task.result.referenceVerified === configKey
      })
      return { ...capability, verified }
    } catch { return { supported: false, verified: false, reason: '请先配置图片模型' } }
  }

  private activeLink(id: string, operation: StorybookOperation, pageId?: string) {
    return this.deps.books.listTaskLinks(id).find((link) => link.operation === operation && link.pageId === (pageId ?? null) && this.deps.books.isTaskCurrent(link) && ['queued', 'running', 'paused'].includes(this.deps.tasks.getById(link.taskId)?.status ?? ''))
  }

  private existing(id: string, operation: StorybookOperation, requestId: string) {
    if (!/^[a-zA-Z0-9-]{1,120}$/.test(requestId)) throw new StorybookError('clientRequestId 格式无效')
    this.book(id)
    const prefix = `storybook:${id}:${operation}:${requestId}:`
    return this.deps.books.listTaskLinks(id).filter((link) => this.deps.tasks.getById(link.taskId)?.clientRequestId?.startsWith(prefix)).map((link) => link.taskId)
  }

  private enqueue(book: StorybookRecord, operation: StorybookOperation, requestId: string, pageId: string | undefined, payload: StorybookImagePayload | StorybookPlanPayload) {
    return this.deps.books.transaction(() => {
      if (this.activeLink(book.id, operation, pageId)) throw new StorybookError('当前目标已在生成，请勿重复提交', 409)
      const reservation = this.deps.books.reserveTarget(book.id, operation, pageId)
      const task = this.deps.tasks.enqueue({
        kind: operation === 'plan' ? 'text' : 'image', maxAttempts: 3,
        clientRequestId: `storybook:${book.id}:${operation}:${requestId}:${pageId ?? 'main'}`,
        modelId: operation === 'plan' ? book.settings.textModel : book.settings.imageModel,
        input: { origin: { kind: 'storybook', id: book.id, label: '专属童话书', state: { operation, pageId, planRevision: reservation.planRevision, characterVersion: reservation.characterVersion, targetVersion: reservation.targetVersion } } },
        queuePayload: payload as unknown as Record<string, unknown>,
      })
      this.deps.books.linkTask({ ...reservation, taskId: task.id, bookId: book.id, operation, pageId: pageId ?? null })
      return task.id
    })
  }

  private cancelObsolete(id: string) {
    for (const link of this.deps.books.listTaskLinks(id)) if (!this.deps.books.isTaskCurrent(link)) this.deps.queue.cancel(link.taskId)
  }
}

export function storybookQueueError(error: unknown): QueueTaskError {
  if (error instanceof QueueTaskError) return error
  if (error instanceof StorybookError) return new QueueTaskError(error.message, error.code, false)
  const cause = error as { status?: number; retryAfterMs?: number; retryable?: boolean; message?: string; name?: string }
  const message = cause?.message ?? ''
  const status = cause?.status ?? Number(/(?:HTTP|error)\s*(\d{3})/i.exec(message)?.[1] ?? 0)
  const retryable = status ? status === 429 || (status >= 500 && status < 600)
    : cause?.retryable ?? (/timeout|timed out|超时|fetch failed|network|ECONN|无法连接/i.test(message) || cause?.name === 'TimeoutError')
  const isSafeLocalDiagnostic = /^(ComfyUI 显存或系统虚拟内存不足|Windows 本地语音合成失败|Edge TTS 合成失败|TTS )/.test(message)
  const safeMessage = isSafeLocalDiagnostic
    ? message
    : status ? `供应商返回 HTTP ${status}，${retryable ? '将按队列重试上限重试' : '请检查授权、模型或参数'}` : retryable ? '供应商连接失败或超时，将按队列上限重试' : '生成失败，请检查模型配置和参考图能力后重试'
  return new QueueTaskError(safeMessage, status ? `upstream_${status}` : 'storybook_generation', retryable, {}, Number.isFinite(cause?.retryAfterMs) ? Math.max(0, Math.min(cause.retryAfterMs!, 86_400_000)) : 0)
}
