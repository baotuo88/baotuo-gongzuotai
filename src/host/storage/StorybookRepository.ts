import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { PrivateAssetPurpose } from './assetRepository'
import {
  StorybookError, type StorybookCharacter, type StorybookConsent, type StorybookDerivedStatus,
  type StorybookDisplayLanguage, type StorybookExportFormat, type StorybookExportRecord,
  type StorybookExportVariant, type StorybookLanguage, type StorybookLibraryItem,
  type StorybookOperation, type StorybookPageAudio, type StorybookPagePatch,
  type StorybookPageRecord, type StorybookPageRevision, type StorybookPageTranslation,
  type StorybookReaderProgress, type StorybookRecord, type StorybookSettings,
  type StorybookSort, type StorybookTaskLink, type StorybookViewMode,
} from '../../shared/storybook/types'
import { validatePagePatch, validateStoryBible, validateStorybookSettings, validateStorybookText, validateStoryPlan } from '../../shared/storybook/validation'

const bookColumns = `id, title, settings_json AS settingsJson, consent_json AS consentJson,
  story_bible_json AS storyBibleJson, revision, plan_revision AS planRevision,
  desired_plan_version AS desiredPlanVersion, confirmed_plan_revision AS confirmedPlanRevision,
  created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt`
const characterColumns = `id, book_id AS bookId, description, source_asset_id AS sourceAssetId,
  reference_asset_id AS referenceAssetId, reference_version AS referenceVersion,
  desired_version AS desiredVersion, locked_at AS lockedAt`
const pageColumns = `id, book_id AS bookId, page_no AS pageNo, page_type AS pageType, title,
  body_text AS text, visual_brief AS visualBrief, character_ids_json AS characterIdsJson,
  scene, composition, prompt, image_asset_id AS imageAssetId, image_revision AS imageRevision,
  text_revision AS textRevision, desired_image_version AS desiredImageVersion,
  generated_character_version AS generatedCharacterVersion, image_status AS imageStatus, last_error AS lastError`
const linkColumns = `task_id AS taskId, book_id AS bookId, page_id AS pageId, character_id AS characterId,
  operation, input_revision AS inputRevision, target_version AS targetVersion,
  plan_revision AS planRevision, character_version AS characterVersion, applied_at AS appliedAt`
const revisionColumns = `id, book_id AS bookId, page_id AS pageId, revision_no AS revisionNo, title,
  body_text AS text, visual_brief AS visualBrief, prompt, image_asset_id AS imageAssetId,
  character_version AS characterVersion, created_at AS createdAt`
const exportColumns = `id, book_id AS bookId, format, variant, file_name AS fileName,
  relative_path AS relativePath, size_bytes AS sizeBytes, book_revision AS bookRevision,
  status, error_message AS errorMessage, missing_pages_json AS missingPagesJson, created_at AS createdAt`
const translationColumns = `page_id AS pageId, language, source_text_revision AS sourceTextRevision,
  translated_title AS title, translated_text AS text, translation_revision AS translationRevision,
  status, task_id AS taskId, last_error AS lastError, updated_at AS updatedAt`
const audioColumns = `page_id AS pageId, language, voice_key AS voiceKey,
  source_text_revision AS sourceTextRevision, audio_asset_id AS audioAssetId, duration_ms AS durationMs,
  status, task_id AS taskId, last_error AS lastError, updated_at AS updatedAt`

const MAX_PAGE_REVISIONS = 20
const MAX_STORY_PAGES = 40

export function deriveStorybookStatus(
  book: Pick<StorybookRecord, 'deletedAt' | 'planRevision'>,
  pages: ReadonlyArray<Pick<StorybookPageRecord, 'imageStatus' | 'imageAssetId'>>,
  activeTaskCount: number,
): StorybookDerivedStatus {
  if (book.deletedAt) return 'deleted'
  if (activeTaskCount > 0 || pages.some((p) => ['queued', 'running', 'paused'].includes(p.imageStatus))) return 'generating'
  if (!pages.length) return book.planRevision > 0 ? 'editing' : 'empty'
  if (pages.some((p) => p.imageStatus === 'failed')) return 'partial_failure'
  if (pages.every((p) => p.imageStatus === 'success' && Boolean(p.imageAssetId))) return 'ready'
  return 'editing'
}

type BookRow = Omit<StorybookRecord, 'settings' | 'consent' | 'storyBible'> & {
  settingsJson: string; consentJson: string | null; storyBibleJson: string | null
}
type PageRow = Omit<StorybookPageRecord, 'characterIds'> & { characterIdsJson: string }
type Target = Pick<StorybookTaskLink, 'targetVersion' | 'inputRevision' | 'planRevision' | 'characterVersion' | 'characterId'>

function conflict(message: string): never {
  throw new StorybookError(message, 409, 'storybook_conflict')
}
function missing(): never {
  throw new StorybookError('童话书或所属资源不存在', 404, 'storybook_not_found')
}
function now(): string { return new Date().toISOString() }

function validateConsent(value: StorybookConsent): StorybookConsent {
  const keys = ['guardian', 'text', 'image', 'photo', 'textConfigKey', 'imageConfigKey']
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some((key) => !keys.includes(key))
    || ['guardian', 'text', 'image', 'photo'].some((key) => typeof value[key as keyof StorybookConsent] !== 'boolean')
    || typeof value.textConfigKey !== 'string' || value.textConfigKey.length > 1000
    || typeof value.imageConfigKey !== 'string' || value.imageConfigKey.length > 1000) {
    throw new StorybookError('外传授权格式不合法')
  }
  return {
    guardian: value.guardian, text: value.text, image: value.image, photo: value.photo,
    textConfigKey: value.textConfigKey, imageConfigKey: value.imageConfigKey,
  }
}

function mapBook(row: BookRow): StorybookRecord {
  const { settingsJson, consentJson, storyBibleJson, ...book } = row
  return {
    ...book,
    settings: validateStorybookSettings(JSON.parse(settingsJson)),
    consent: consentJson ? validateConsent(JSON.parse(consentJson)) : null,
    storyBible: storyBibleJson ? validateStoryBible(JSON.parse(storyBibleJson)) : null,
  }
}
function mapPage(row: PageRow): StorybookPageRecord {
  const { characterIdsJson, ...page } = row
  const ids: unknown = JSON.parse(characterIdsJson)
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new StorybookError('分镜角色数据损坏', 422)
  return { ...page, characterIds: ids as string[] }
}

type ExportRow = Omit<StorybookExportRecord, 'missingPages'> & { missingPagesJson: string }

function mapExport(row: ExportRow): StorybookExportRecord {
  const { missingPagesJson, ...rest } = row
  let missingPages: number[] = []
  try {
    const parsed = JSON.parse(missingPagesJson) as unknown
    if (Array.isArray(parsed)) missingPages = parsed.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
  } catch { /* ignore */ }
  return { ...rest, missingPages }
}

export class StorybookRepository {
  constructor(private readonly db: Database.Database) {}

  transaction<T>(fn: () => T): T { return this.db.transaction(fn)() }

  createBook(input: StorybookSettings): StorybookRecord {
    const settings = validateStorybookSettings(input)
    return this.transaction(() => {
      const id = randomUUID()
      const timestamp = now()
      this.db.prepare(`INSERT INTO storybooks (id, title, settings_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)`).run(id, `${settings.protagonistName}的童话书`, JSON.stringify(settings), timestamp, timestamp)
      this.db.prepare(`INSERT INTO storybook_characters (id, book_id, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)`).run(randomUUID(), id, settings.description, timestamp, timestamp)
      return this.requireBook(id)
    })
  }

  getBook(id: string, includeDeleted = false): StorybookRecord | null {
    const row = this.db.prepare(`SELECT ${bookColumns} FROM storybooks
      WHERE id = ? AND (? OR deleted_at IS NULL)`).get(id, Number(includeDeleted)) as BookRow | undefined
    return row ? mapBook(row) : null
  }

  listBooks(
    limit = 20,
    offset = 0,
    query = '',
    sort: StorybookSort = 'updated_desc',
    includeDeleted = false,
  ): { items: StorybookLibraryItem[]; total: number } {
    if (!Number.isInteger(limit) || !Number.isInteger(offset) || limit < 1 || offset < 0
      || typeof query !== 'string' || query.length > 200) throw new StorybookError('分页或搜索参数不合法')
    const orderBy: Record<StorybookSort, string> = {
      updated_desc: 'updated_at DESC, rowid DESC',
      updated_asc: 'updated_at ASC, rowid ASC',
      created_desc: 'created_at DESC, rowid DESC',
      title_asc: 'title COLLATE NOCASE ASC, updated_at DESC',
    }
    const order = orderBy[sort]
    if (!order) throw new StorybookError('排序参数不合法')
    const pattern = `%${query.trim().replace(/[\\%_]/g, (match) => `\\${match}`)}%`
    const deletedClause = includeDeleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'
    const where = `${deletedClause} AND (title LIKE @pattern ESCAPE '\\' OR COALESCE(json_extract(settings_json, '$.protagonistName'), '') LIKE @pattern ESCAPE '\\')`
    const rows = this.db.prepare(`SELECT ${bookColumns} FROM storybooks WHERE ${where}
      ORDER BY ${order} LIMIT @limit OFFSET @offset`).all({ pattern, limit: Math.min(limit, 100), offset }) as BookRow[]
    const { total } = this.db.prepare(`SELECT COUNT(*) AS total FROM storybooks WHERE ${where}`).get({ pattern }) as { total: number }
    const items: StorybookLibraryItem[] = rows.map((row) => {
      const book = mapBook(row)
      const pages = (this.db.prepare(`SELECT page_no AS pageNo, image_asset_id AS imageAssetId, image_status AS imageStatus FROM storybook_pages WHERE book_id = ? ORDER BY page_no`)
        .all(book.id) as Array<{ pageNo: number; imageAssetId: string | null; imageStatus: StorybookPageRecord['imageStatus'] }>)
      const { activeCount } = this.db.prepare(`SELECT COUNT(*) AS activeCount FROM storybook_task_links l
        JOIN tasks t ON t.id = l.task_id
        WHERE l.book_id = ? AND t.status IN ('queued','running','paused')`).get(book.id) as { activeCount: number }
      const cover = pages.find((p) => p.pageNo === 0)
      const successCount = pages.filter((p) => p.imageStatus === 'success' && p.imageAssetId).length
      const failedCount = pages.filter((p) => p.imageStatus === 'failed').length
      const staleCount = pages.filter((p) => p.imageStatus === 'stale').length
      return {
        ...book,
        coverAssetId: cover?.imageAssetId ?? null,
        pageCount: pages.length,
        successCount,
        activeCount,
        failedCount,
        staleCount,
        derivedStatus: deriveStorybookStatus(book, pages, activeCount),
      }
    })
    return { items, total }
  }

  getCharacter(bookId: string): StorybookCharacter {
    this.requireBook(bookId)
    const character = this.db.prepare(`SELECT ${characterColumns} FROM storybook_characters WHERE book_id = ?`).get(bookId) as StorybookCharacter | undefined
    return character ?? missing()
  }

  getPages(bookId: string): StorybookPageRecord[] {
    this.requireBook(bookId)
    return (this.db.prepare(`SELECT ${pageColumns} FROM storybook_pages WHERE book_id = ? ORDER BY page_no`).all(bookId) as PageRow[]).map(mapPage)
  }

  getPage(bookId: string, pageId: string): StorybookPageRecord {
    this.requireBook(bookId)
    const page = this.db.prepare(`SELECT ${pageColumns} FROM storybook_pages WHERE book_id = ? AND id = ?`).get(bookId, pageId) as PageRow | undefined
    return page ? mapPage(page) : missing()
  }

  updateBook(bookId: string, expectedRevision: number, input: StorybookSettings): StorybookRecord {
    const settings = validateStorybookSettings(input)
    return this.transaction(() => {
      const book = this.requireRevision(bookId, expectedRevision)
      if (JSON.stringify(book.settings) === JSON.stringify(settings)) return book
      const character = this.getCharacter(bookId)
      const characterChanged = settings.description !== book.settings.description || settings.style !== book.settings.style
        || settings.protagonistName !== book.settings.protagonistName || settings.ageBand !== book.settings.ageBand
      if (character.lockedAt && characterChanged) conflict('请先解锁角色，再修改角色描述、昵称、年龄或画风')
      const providerChanged = settings.textBackendId !== book.settings.textBackendId
        || settings.textModel !== book.settings.textModel
        || settings.imageBackendId !== book.settings.imageBackendId
        || settings.imageModel !== book.settings.imageModel
      const prefOnlyChange = !characterChanged && !providerChanged
        && settings.theme === book.settings.theme
        && settings.customTheme === book.settings.customTheme
        && settings.requestedPages === book.settings.requestedPages
        && settings.consistency === book.settings.consistency
      if (prefOnlyChange) {
        this.db.prepare('UPDATE storybooks SET settings_json = ? WHERE id = ?').run(JSON.stringify(settings), bookId)
        return this.bumpRevision(bookId)
      }
      const keepConsent = !characterChanged && !providerChanged
      this.db.prepare(`UPDATE storybooks SET settings_json = ?, consent_json = CASE WHEN ? THEN consent_json ELSE NULL END WHERE id = ?`)
        .run(JSON.stringify(settings), Number(keepConsent), bookId)
      this.db.prepare(`UPDATE storybook_characters SET description = ?, desired_version = desired_version + 1,
        reference_asset_id = CASE WHEN ? THEN NULL ELSE reference_asset_id END, updated_at = ? WHERE book_id = ?`)
        .run(settings.description, Number(characterChanged), now(), bookId)
      this.invalidatePlan(bookId)
      return this.bumpRevision(bookId)
    })
  }

  saveConsent(bookId: string, expectedRevision: number, input: StorybookConsent): StorybookRecord {
    const consent = validateConsent(input)
    return this.transaction(() => {
      const book = this.requireRevision(bookId, expectedRevision)
      if (JSON.stringify(book.consent) === JSON.stringify(consent)) return book
      const old = book.consent
      // Revocation/config changes must also invalidate already-enqueued illustration work.
      if (old && ((old.guardian && !consent.guardian) || (old.text && !consent.text)
        || (old.image && !consent.image) || (old.photo && !consent.photo)
        || old.textConfigKey !== consent.textConfigKey || old.imageConfigKey !== consent.imageConfigKey)) this.invalidatePlan(bookId)
      this.db.prepare('UPDATE storybooks SET consent_json = ? WHERE id = ?').run(JSON.stringify(consent), bookId)
      return this.bumpRevision(bookId)
    })
  }

  saveCharacter(bookId: string, expectedRevision: number, patch: { sourceAssetId?: string | null; referenceAssetId?: string | null }): StorybookRecord {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)
      || Object.keys(patch).some((key) => !['sourceAssetId', 'referenceAssetId'].includes(key))) throw new StorybookError('角色素材参数不合法')
    return this.transaction(() => {
      const book = this.requireRevision(bookId, expectedRevision)
      const character = this.getCharacter(bookId)
      const source = patch.sourceAssetId === undefined ? character.sourceAssetId : patch.sourceAssetId
      const reference = patch.referenceAssetId === undefined ? character.referenceAssetId : patch.referenceAssetId
      if (source !== null) this.requireImage(source, bookId, 'source')
      if (reference !== null) this.requireImage(reference, bookId, 'reference')
      if (source === character.sourceAssetId && reference === character.referenceAssetId) return book
      const onlyRemoveSource = source === null && reference === character.referenceAssetId
      if (character.lockedAt && !onlyRemoveSource) conflict('请先解锁角色，再修改参考素材')
      this.db.prepare(`UPDATE storybook_characters SET source_asset_id = ?, reference_asset_id = ?,
        desired_version = desired_version + 1, updated_at = ? WHERE book_id = ?`).run(source, reference, now(), bookId)
      // Removing the original photo does not change the canonical locked illustration.
      const consent = onlyRemoveSource && book.consent ? { ...book.consent, photo: false } : null
      this.db.prepare('UPDATE storybooks SET consent_json = ? WHERE id = ?').run(consent ? JSON.stringify(consent) : null, bookId)
      if (!onlyRemoveSource) this.invalidatePlan(bookId)
      return this.bumpRevision(bookId)
    })
  }

  lockCharacter(bookId: string, expectedRevision: number, referenceAssetId: string): StorybookRecord {
    return this.transaction(() => {
      this.requireRevision(bookId, expectedRevision)
      const character = this.getCharacter(bookId)
      if (character.lockedAt) conflict('角色已锁定')
      if (!referenceAssetId || character.referenceAssetId !== referenceAssetId) conflict('只能锁定当前角色参考图')
      this.requireImage(referenceAssetId, bookId, 'reference')
      this.db.prepare(`UPDATE storybook_characters SET locked_at = ?, reference_version = reference_version + 1,
        desired_version = desired_version + 1, updated_at = ? WHERE book_id = ?`).run(now(), now(), bookId)
      this.invalidatePlan(bookId)
      return this.bumpRevision(bookId)
    })
  }

  unlockCharacter(bookId: string, expectedRevision: number): StorybookRecord {
    return this.transaction(() => {
      this.requireRevision(bookId, expectedRevision)
      this.db.prepare(`UPDATE storybook_characters SET locked_at = NULL, desired_version = desired_version + 1,
        updated_at = ? WHERE book_id = ?`).run(now(), bookId)
      this.invalidatePlan(bookId)
      return this.bumpRevision(bookId)
    })
  }

  confirmPlan(bookId: string, expectedRevision: number, planRevision: number): StorybookRecord {
    return this.transaction(() => {
      const book = this.requireRevision(bookId, expectedRevision)
      const character = this.getCharacter(bookId)
      if (!character.lockedAt || !book.storyBible || !Number.isInteger(planRevision) || planRevision <= 0
        || book.planRevision !== planRevision || book.desiredPlanVersion !== planRevision
        || this.getPages(bookId).length !== book.settings.requestedPages + 1) conflict('只能确认当前已成功保存的分镜')
      this.requireImage(character.referenceAssetId, bookId, 'reference')
      this.db.prepare('UPDATE storybooks SET confirmed_plan_revision = ? WHERE id = ?').run(planRevision, bookId)
      return this.bumpRevision(bookId)
    })
  }

  updatePagePrompt(bookId: string, pageId: string, expectedRevision: number, input: string): StorybookRecord {
    const prompt = validateStorybookText(input, '插画提示词', 4000)
    return this.transaction(() => {
      const book = this.requireRevision(bookId, expectedRevision)
      const page = this.getPage(bookId, pageId)
      if (page.prompt === prompt) return book
      this.snapshotPageRevision(page)
      this.db.prepare(`UPDATE storybook_pages SET prompt = ?, desired_image_version = desired_image_version + 1,
        image_status = CASE WHEN image_asset_id IS NULL THEN 'idle' ELSE 'stale' END,
        last_error = NULL, updated_at = ? WHERE id = ?`).run(prompt, now(), pageId)
      this.db.prepare('UPDATE storybooks SET confirmed_plan_revision = 0 WHERE id = ?').run(bookId)
      return this.bumpRevision(bookId)
    })
  }

  updatePage(bookId: string, pageId: string, expectedRevision: number, rawPatch: StorybookPagePatch): StorybookRecord {
    const patch = validatePagePatch(rawPatch)
    return this.transaction(() => {
      const book = this.requireRevision(bookId, expectedRevision)
      const page = this.getPage(bookId, pageId)
      const nextTitle = patch.title ?? page.title
      const nextText = patch.text ?? page.text
      const nextBrief = patch.visualBrief ?? page.visualBrief
      const nextPrompt = patch.prompt ?? page.prompt
      const textChanged = nextTitle !== page.title || nextText !== page.text
      const visualChanged = nextBrief !== page.visualBrief || nextPrompt !== page.prompt || patch.markImageStale === true
      if (!textChanged && !visualChanged) return book
      this.snapshotPageRevision(page)
      const nextTextRevision = textChanged ? page.textRevision + 1 : page.textRevision
      const nextDesiredImageVersion = visualChanged ? page.desiredImageVersion + 1 : page.desiredImageVersion
      const nextImageStatus = visualChanged
        ? (page.imageAssetId ? 'stale' : 'idle')
        : page.imageStatus
      this.db.prepare(`UPDATE storybook_pages SET title = ?, body_text = ?, visual_brief = ?, prompt = ?,
        text_revision = ?, desired_image_version = ?, image_status = ?,
        last_error = CASE WHEN ? THEN NULL ELSE last_error END, updated_at = ? WHERE id = ? AND book_id = ?`)
        .run(nextTitle, nextText, nextBrief, nextPrompt, nextTextRevision, nextDesiredImageVersion, nextImageStatus, Number(visualChanged), now(), pageId, bookId)
      if (page.pageNo === 0 && patch.title !== undefined) {
        this.db.prepare('UPDATE storybooks SET title = ? WHERE id = ?').run(nextTitle, bookId)
      }
      if (textChanged) {
        this.invalidateTextDependents(pageId, 'zh-CN')
      }
      return this.bumpRevision(bookId)
    })
  }

  listPageRevisions(bookId: string, pageId: string): { revisions: StorybookPageRevision[]; totalImageBytes: number } {
    this.getPage(bookId, pageId)
    const revisions = this.db.prepare(`SELECT ${revisionColumns} FROM storybook_page_revisions
      WHERE book_id = ? AND page_id = ? ORDER BY revision_no DESC`).all(bookId, pageId) as StorybookPageRevision[]
    const { totalBytes } = this.db.prepare(`SELECT COALESCE(SUM(a.size_bytes), 0) AS totalBytes FROM (
        SELECT DISTINCT image_asset_id FROM storybook_page_revisions WHERE book_id = ? AND page_id = ? AND image_asset_id IS NOT NULL
      ) r JOIN assets a ON a.id = r.image_asset_id AND a.deleted_at IS NULL`).get(bookId, pageId) as { totalBytes: number }
    return { revisions, totalImageBytes: totalBytes }
  }

  restorePageRevision(bookId: string, pageId: string, revisionNo: number, expectedRevision: number): StorybookRecord {
    if (!Number.isSafeInteger(revisionNo) || revisionNo <= 0) throw new StorybookError('历史版本号无效')
    return this.transaction(() => {
      this.requireRevision(bookId, expectedRevision)
      const page = this.getPage(bookId, pageId)
      const target = this.db.prepare(`SELECT ${revisionColumns} FROM storybook_page_revisions
        WHERE book_id = ? AND page_id = ? AND revision_no = ?`).get(bookId, pageId, revisionNo) as StorybookPageRevision | undefined
      if (!target) throw new StorybookError('指定的页面历史版本不存在', 404, 'storybook_revision_not_found')
      this.snapshotPageRevision(page)
      let restoredImageId: string | null = null
      if (target.imageAssetId) {
        try {
          this.requireImage(target.imageAssetId, bookId, 'illustration')
          restoredImageId = target.imageAssetId
        } catch {
          restoredImageId = null
        }
      }
      const nextStatus: StorybookPageRecord['imageStatus'] = restoredImageId ? 'success' : 'idle'
      this.db.prepare(`UPDATE storybook_pages SET title = ?, body_text = ?, visual_brief = ?, prompt = ?,
        image_asset_id = ?, generated_character_version = ?, image_status = ?, last_error = NULL,
        text_revision = text_revision + 1, desired_image_version = desired_image_version + 1, updated_at = ?
        WHERE id = ? AND book_id = ?`)
        .run(target.title, target.text, target.visualBrief, target.prompt, restoredImageId, target.characterVersion, nextStatus, now(), pageId, bookId)
      if (page.pageNo === 0) {
        this.db.prepare('UPDATE storybooks SET title = ? WHERE id = ?').run(target.title, bookId)
      }
      this.invalidateTextDependents(pageId, 'zh-CN')
      return this.bumpRevision(bookId)
    })
  }

  reorderPages(bookId: string, orderedStoryPageIds: string[], expectedRevision: number): StorybookRecord {
    return this.transaction(() => {
      this.requireRevision(bookId, expectedRevision)
      const pages = this.getPages(bookId)
      const storyPages = pages.filter((p) => p.pageType === 'story')
      if (!storyPages.length) conflict('当前没有可排序的正文页')
      if (orderedStoryPageIds.length !== storyPages.length
        || new Set(orderedStoryPageIds).size !== storyPages.length
        || orderedStoryPageIds.some((id) => !storyPages.some((p) => p.id === id))) {
        throw new StorybookError('排序页列表必须包含本书全部正文页且不能重复，封面固定在第 0 页')
      }
      const unchanged = storyPages.every((page, idx) => page.id === orderedStoryPageIds[idx])
      if (unchanged) return this.requireBook(bookId)
      const timestamp = now()
      const shift = this.db.prepare('UPDATE storybook_pages SET page_no = ?, updated_at = ? WHERE id = ? AND book_id = ?')
      // Two-phase renumber avoids UNIQUE(book_id, page_no) conflicts.
      orderedStoryPageIds.forEach((id, idx) => shift.run(1001 + idx, timestamp, id, bookId))
      orderedStoryPageIds.forEach((id, idx) => shift.run(idx + 1, timestamp, id, bookId))
      return this.bumpRevision(bookId)
    })
  }

  insertPage(
    bookId: string,
    expectedRevision: number,
    input: { afterPageId?: string | null; title?: string; text?: string; visualBrief?: string; prompt?: string },
  ): { book: StorybookRecord; page: StorybookPageRecord } {
    return this.transaction(() => {
      const book = this.requireRevision(bookId, expectedRevision)
      const pages = this.getPages(bookId)
      const storyPages = pages.filter((p) => p.pageType === 'story')
      if (!pages.length || !pages.some((p) => p.pageType === 'cover')) conflict('请先生成故事分镜，再插入页面')
      if (storyPages.length >= MAX_STORY_PAGES) throw new StorybookError(`单本童话书最多支持 ${MAX_STORY_PAGES} 页正文`, 422)
      let insertAfterNo = storyPages.length
      if (input.afterPageId) {
        const anchor = this.getPage(bookId, input.afterPageId)
        insertAfterNo = anchor.pageNo
      }
      const title = validateStorybookText(input.title?.trim() || `新的一页`, '页标题', 120)
      const text = validateStorybookText(input.text?.trim() || `${book.settings.protagonistName}继续向前走，迎来一段新的发现。`, '页正文', 1000)
      const visualBrief = validateStorybookText(input.visualBrief?.trim() || `${book.settings.protagonistName}在温暖柔和的绘本场景中探索`, '画面描述', 4000)
      const prompt = validateStorybookText(input.prompt?.trim() || visualBrief, '插画提示词', 4000)
      const timestamp = now()
      const toShift = storyPages.filter((p) => p.pageNo > insertAfterNo).sort((a, b) => b.pageNo - a.pageNo)
      const shift = this.db.prepare('UPDATE storybook_pages SET page_no = ?, updated_at = ? WHERE id = ? AND book_id = ?')
      for (const p of toShift) shift.run(1000 + p.pageNo + 1, timestamp, p.id, bookId)
      const newPageId = randomUUID()
      this.db.prepare(`INSERT INTO storybook_pages (id, book_id, page_no, page_type, title, body_text,
        visual_brief, character_ids_json, scene, composition, prompt, created_at, updated_at)
        VALUES (?, ?, ?, 'story', ?, ?, ?, '["hero"]', 'story', 'medium', ?, ?, ?)`)
        .run(newPageId, bookId, insertAfterNo + 1, title, text, visualBrief, prompt, timestamp, timestamp)
      for (const p of toShift) shift.run(p.pageNo + 1, timestamp, p.id, bookId)
      const updated = this.bumpRevision(bookId)
      return { book: updated, page: this.getPage(bookId, newPageId) }
    })
  }

  deletePage(bookId: string, pageId: string, expectedRevision: number): StorybookRecord {
    return this.transaction(() => {
      this.requireRevision(bookId, expectedRevision)
      const page = this.getPage(bookId, pageId)
      if (page.pageType === 'cover' || page.pageNo === 0) conflict('封面不能删除')
      const storyPages = this.getPages(bookId).filter((p) => p.pageType === 'story')
      if (storyPages.length <= 1) conflict('至少需要保留 1 页正文')
      this.db.prepare('DELETE FROM storybook_pages WHERE id = ? AND book_id = ?').run(pageId, bookId)
      const remaining = this.getPages(bookId).filter((p) => p.pageType === 'story')
      const timestamp = now()
      const shift = this.db.prepare('UPDATE storybook_pages SET page_no = ?, updated_at = ? WHERE id = ? AND book_id = ?')
      remaining.forEach((p, idx) => shift.run(1001 + idx, timestamp, p.id, bookId))
      remaining.forEach((p, idx) => shift.run(idx + 1, timestamp, p.id, bookId))
      return this.bumpRevision(bookId)
    })
  }

  softDelete(bookId: string, expectedRevision: number): void {
    this.transaction(() => {
      this.requireRevision(bookId, expectedRevision)
      this.invalidatePlan(bookId)
      this.db.prepare(`UPDATE storybook_characters SET desired_version = desired_version + 1 WHERE book_id = ?`).run(bookId)
      this.db.prepare(`UPDATE storybooks SET deleted_at = ?, updated_at = ?, revision = revision + 1, consent_json = NULL WHERE id = ?`).run(now(), now(), bookId)
    })
  }

  restoreBook(bookId: string): StorybookRecord {
    return this.transaction(() => {
      const book = this.getBook(bookId, true)
      if (!book) missing()
      if (!book.deletedAt) conflict('作品未被删除，无需恢复')
      this.db.prepare('UPDATE storybooks SET deleted_at = NULL, updated_at = ?, revision = revision + 1 WHERE id = ?').run(now(), bookId)
      return this.requireBook(bookId)
    })
  }

  duplicateBook(
    bookId: string,
    cloneAsset: (assetId: string, newBookId: string, purpose: PrivateAssetPurpose) => string | null,
  ): StorybookRecord {
    return this.transaction(() => {
      const source = this.requireBook(bookId)
      const character = this.getCharacter(bookId)
      const pages = this.getPages(bookId)
      const newBookId = randomUUID()
      const timestamp = now()
      const copyTitle = `${source.title || `${source.settings.protagonistName}的童话书`}（副本）`.slice(0, 120)
      this.db.prepare(`INSERT INTO storybooks (id, title, settings_json, consent_json, story_bible_json,
        revision, plan_revision, desired_plan_version, confirmed_plan_revision, created_at, updated_at)
        VALUES (?, ?, ?, NULL, ?, 1, ?, ?, ?, ?, ?)`)
        .run(
          newBookId, copyTitle, JSON.stringify(source.settings),
          source.storyBible ? JSON.stringify(source.storyBible) : null,
          source.planRevision, source.desiredPlanVersion, source.confirmedPlanRevision,
          timestamp, timestamp,
        )
      // Do NOT copy original uploaded photo across books; clone canonical reference illustration only.
      const clonedRef = character.referenceAssetId ? cloneAsset(character.referenceAssetId, newBookId, 'reference') : null
      this.db.prepare(`INSERT INTO storybook_characters (id, book_id, description, source_asset_id,
        reference_asset_id, reference_version, desired_version, locked_at, created_at, updated_at)
        VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`)
        .run(
          randomUUID(), newBookId, character.description, clonedRef,
          clonedRef ? character.referenceVersion : 0, character.desiredVersion,
          clonedRef ? character.lockedAt : null, timestamp, timestamp,
        )
      const insertPage = this.db.prepare(`INSERT INTO storybook_pages (id, book_id, page_no, page_type, title, body_text,
        visual_brief, character_ids_json, scene, composition, prompt, image_asset_id, image_revision, text_revision,
        desired_image_version, generated_character_version, image_status, last_error, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`)
      for (const page of pages) {
        const clonedImg = page.imageAssetId ? cloneAsset(page.imageAssetId, newBookId, 'illustration') : null
        const status: StorybookPageRecord['imageStatus'] = clonedImg
          ? (page.imageStatus === 'stale' ? 'stale' : 'success')
          : 'idle'
        insertPage.run(
          randomUUID(), newBookId, page.pageNo, page.pageType, page.title, page.text,
          page.visualBrief, JSON.stringify(page.characterIds), page.scene, page.composition, page.prompt,
          clonedImg, clonedImg ? page.imageRevision : 0, page.textRevision,
          page.desiredImageVersion, clonedImg ? page.generatedCharacterVersion : null,
          status, timestamp, timestamp,
        )
      }
      return this.requireBook(newBookId)
    })
  }

  purgeBook(bookId: string): { taskIds: string[]; privateAssetIds: string[]; exportRelativePaths: string[] } {
    return this.transaction(() => {
      const book = this.getBook(bookId, true)
      if (!book) missing()
      const taskIds = (this.db.prepare('SELECT task_id AS taskId FROM storybook_task_links WHERE book_id = ?').all(bookId) as Array<{ taskId: string }>).map((r) => r.taskId)
      const privateAssetIds = (this.db.prepare('SELECT id FROM assets WHERE private_book_id = ?').all(bookId) as Array<{ id: string }>).map((r) => r.id)
      const exportRelativePaths = (this.db.prepare("SELECT relative_path AS relativePath FROM storybook_exports WHERE book_id = ? AND relative_path != ''").all(bookId) as Array<{ relativePath: string }>).map((r) => r.relativePath)

      // Scrub private payloads/results from linked task history so deleted book assets are unreferenced and private prompts are removed.
      for (const taskId of taskIds) {
        this.db.prepare(`UPDATE tasks SET queue_payload_json = NULL, result_json = '{}',
          input_json = json_object('origin', json_object('kind', 'storybook', 'id', ?, 'label', '已永久删除的童话书'))
          WHERE id = ?`).run(bookId, taskId)
      }
      // Clear FK from assets.private_book_id before deleting storybooks row; caller will safely hardDelete unreferenced assets.
      this.db.prepare('UPDATE assets SET private_book_id = NULL, private_purpose = NULL, deleted_at = COALESCE(deleted_at, ?) WHERE private_book_id = ?').run(now(), bookId)
      this.db.prepare('DELETE FROM storybooks WHERE id = ?').run(bookId)
      return { taskIds, privateAssetIds, exportRelativePaths }
    })
  }

  createExportRecord(input: {
    id: string
    bookId: string
    format: StorybookExportFormat
    variant: StorybookExportVariant
    fileName: string
    bookRevision: number
    missingPages?: number[]
  }): StorybookExportRecord {
    const timestamp = now()
    this.db.prepare(`INSERT INTO storybook_exports (id, book_id, format, variant, file_name, relative_path,
      size_bytes, book_revision, status, error_message, missing_pages_json, created_at)
      VALUES (?, ?, ?, ?, ?, '', 0, ?, 'running', NULL, ?, ?)`)
      .run(input.id, input.bookId, input.format, input.variant, input.fileName, input.bookRevision, JSON.stringify(input.missingPages ?? []), timestamp)
    return this.getExportById(input.id)!
  }

  finishExportRecord(
    id: string,
    patch: { status: 'success' | 'failed'; relativePath?: string; sizeBytes?: number; errorMessage?: string | null; fileName?: string; missingPages?: number[] },
  ): StorybookExportRecord | null {
    this.db.prepare(`UPDATE storybook_exports SET status = ?, relative_path = COALESCE(?, relative_path),
      size_bytes = COALESCE(?, size_bytes), error_message = ?, file_name = COALESCE(?, file_name),
      missing_pages_json = COALESCE(?, missing_pages_json) WHERE id = ?`)
      .run(
        patch.status,
        patch.relativePath ?? null,
        patch.sizeBytes ?? null,
        patch.errorMessage ?? null,
        patch.fileName ?? null,
        patch.missingPages ? JSON.stringify(patch.missingPages) : null,
        id,
      )
    return this.getExportById(id)
  }

  listExports(bookId: string, limit = 30): StorybookExportRecord[] {
    this.requireBook(bookId)
    const rows = this.db.prepare(`SELECT ${exportColumns} FROM storybook_exports WHERE book_id = ?
      ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(bookId, Math.min(Math.max(limit, 1), 100)) as ExportRow[]
    return rows.map(mapExport)
  }

  getExportById(exportId: string): StorybookExportRecord | null {
    const row = this.db.prepare(`SELECT ${exportColumns} FROM storybook_exports WHERE id = ?`).get(exportId) as ExportRow | undefined
    return row ? mapExport(row) : null
  }

  // ---- P2: Bilingual translations, per-page TTS audio & reader progress ----

  listTranslations(bookId: string): StorybookPageTranslation[] {
    this.requireBook(bookId)
    return this.db.prepare(`SELECT t.page_id AS pageId, t.language, t.source_text_revision AS sourceTextRevision,
      t.translated_title AS title, t.translated_text AS text, t.translation_revision AS translationRevision,
      t.status, t.task_id AS taskId, t.last_error AS lastError, t.updated_at AS updatedAt
      FROM storybook_page_translations t
      JOIN storybook_pages p ON p.id = t.page_id
      WHERE p.book_id = ? ORDER BY p.page_no, t.language`).all(bookId) as StorybookPageTranslation[]
  }

  getTranslation(pageId: string, language: StorybookLanguage): StorybookPageTranslation | null {
    return this.db.prepare(`SELECT ${translationColumns} FROM storybook_page_translations
      WHERE page_id = ? AND language = ?`).get(pageId, language) as StorybookPageTranslation | undefined ?? null
  }

  updateTranslation(
    bookId: string,
    pageId: string,
    language: StorybookLanguage,
    expectedRevision: number,
    patch: { title: string; text: string },
  ): StorybookRecord {
    const title = validateStorybookText(patch.title, '译文标题', 180)
    const text = validateStorybookText(patch.text, '译文正文', 1600)
    return this.transaction(() => {
      this.requireRevision(bookId, expectedRevision)
      const page = this.getPage(bookId, pageId)
      const existing = this.getTranslation(pageId, language)
      const nextRev = (existing?.translationRevision ?? 0) + 1
      this.db.prepare(`INSERT INTO storybook_page_translations (
        page_id, language, source_text_revision, translated_title, translated_text,
        translation_revision, status, task_id, last_error, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'success', NULL, NULL, ?)
      ON CONFLICT(page_id, language) DO UPDATE SET
        source_text_revision = excluded.source_text_revision,
        translated_title = excluded.translated_title,
        translated_text = excluded.translated_text,
        translation_revision = excluded.translation_revision,
        status = 'success',
        task_id = NULL,
        last_error = NULL,
        updated_at = excluded.updated_at`)
        .run(pageId, language, page.textRevision, title, text, nextRev, now())
      // Editing a translation invalidates ONLY that language's audio, never the source text or other languages.
      this.db.prepare(`UPDATE storybook_page_audio SET status = 'stale', updated_at = ?
        WHERE page_id = ? AND language = ? AND status = 'success'`).run(now(), pageId, language)
      return this.bumpRevision(bookId)
    })
  }

  markTranslationQueued(pageId: string, language: StorybookLanguage, sourceTextRevision: number, taskId: string): void {
    this.db.prepare(`INSERT INTO storybook_page_translations (
      page_id, language, source_text_revision, translated_title, translated_text,
      translation_revision, status, task_id, last_error, updated_at
    ) VALUES (?, ?, ?, '', '', 0, 'queued', ?, NULL, ?)
    ON CONFLICT(page_id, language) DO UPDATE SET
      source_text_revision = excluded.source_text_revision,
      status = 'queued',
      task_id = excluded.task_id,
      last_error = NULL,
      updated_at = excluded.updated_at`).run(pageId, language, sourceTextRevision, taskId, now())
  }

  listAudio(bookId: string): StorybookPageAudio[] {
    this.requireBook(bookId)
    return this.db.prepare(`SELECT a.page_id AS pageId, a.language, a.voice_key AS voiceKey,
      a.source_text_revision AS sourceTextRevision, a.audio_asset_id AS audioAssetId, a.duration_ms AS durationMs,
      a.status, a.task_id AS taskId, a.last_error AS lastError, a.updated_at AS updatedAt
      FROM storybook_page_audio a
      JOIN storybook_pages p ON p.id = a.page_id
      WHERE p.book_id = ? ORDER BY p.page_no, a.language, a.updated_at DESC`).all(bookId) as StorybookPageAudio[]
  }

  getAudio(pageId: string, language: StorybookLanguage, voiceKey: string): StorybookPageAudio | null {
    return this.db.prepare(`SELECT ${audioColumns} FROM storybook_page_audio
      WHERE page_id = ? AND language = ? AND voice_key = ?`).get(pageId, language, voiceKey) as StorybookPageAudio | undefined ?? null
  }

  markAudioQueued(pageId: string, language: StorybookLanguage, voiceKey: string, sourceTextRevision: number, taskId: string): void {
    this.db.prepare(`INSERT INTO storybook_page_audio (
      page_id, language, voice_key, source_text_revision, audio_asset_id, duration_ms,
      status, task_id, last_error, updated_at
    ) VALUES (?, ?, ?, ?, NULL, 0, 'queued', ?, NULL, ?)
    ON CONFLICT(page_id, language, voice_key) DO UPDATE SET
      source_text_revision = excluded.source_text_revision,
      status = 'queued',
      task_id = excluded.task_id,
      last_error = NULL,
      updated_at = excluded.updated_at`).run(pageId, language, voiceKey, sourceTextRevision, taskId, now())
  }

  getReaderProgress(bookId: string): StorybookReaderProgress | null {
    this.requireBook(bookId)
    return this.db.prepare(`SELECT page_no AS pageNo, language, mode, updated_at AS updatedAt
      FROM storybook_reader_state WHERE book_id = ?`).get(bookId) as StorybookReaderProgress | undefined ?? null
  }

  saveReaderProgress(bookId: string, input: { pageNo: number; language: StorybookDisplayLanguage; mode: StorybookViewMode }): StorybookReaderProgress {
    this.requireBook(bookId)
    const timestamp = now()
    this.db.prepare(`INSERT INTO storybook_reader_state (book_id, page_no, language, mode, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(book_id) DO UPDATE SET
        page_no = excluded.page_no,
        language = excluded.language,
        mode = excluded.mode,
        updated_at = excluded.updated_at`).run(bookId, Math.max(0, Math.trunc(input.pageNo)), input.language, input.mode, timestamp)
    return this.getReaderProgress(bookId)!
  }

  /** Call together with tasks.enqueue + linkTask inside transaction(). */
  reserveTarget(bookId: string, operation: StorybookOperation, pageId?: string): Target {
    if (!this.db.inTransaction) conflict('任务预留必须与任务入队和关联处于同一事务')
    const book = this.requireBook(bookId)
    const character = this.getCharacter(bookId)
    let targetVersion: number
    if (operation === 'character') {
      if (pageId || character.lockedAt) conflict('角色锁定后不能生成角色图')
      if (character.sourceAssetId !== null) this.requireImage(character.sourceAssetId, bookId, 'source')
      if (character.referenceAssetId !== null) this.requireImage(character.referenceAssetId, bookId, 'reference')
      targetVersion = character.desiredVersion + 1
      this.db.prepare('UPDATE storybook_characters SET desired_version = ? WHERE id = ?').run(targetVersion, character.id)
    } else if (operation === 'plan') {
      if (pageId || !character.lockedAt) conflict('请先确认并锁定角色')
      this.requireImage(character.referenceAssetId, bookId, 'reference')
      targetVersion = book.desiredPlanVersion + 1
      this.db.prepare('UPDATE storybooks SET desired_plan_version = ?, confirmed_plan_revision = 0 WHERE id = ?').run(targetVersion, bookId)
      this.db.prepare(`UPDATE storybook_pages SET desired_image_version = desired_image_version + 1,
        image_status = CASE WHEN image_asset_id IS NULL THEN 'idle' ELSE 'stale' END, last_error = NULL
        WHERE book_id = ? AND image_status IN ('queued', 'running', 'paused')`).run(bookId)
    } else if (operation === 'illustration') {
      if (!pageId || !character.lockedAt || !book.planRevision || book.confirmedPlanRevision !== book.planRevision
        || book.desiredPlanVersion !== book.planRevision) conflict('请先确认当前分镜和角色')
      this.requireImage(character.referenceAssetId, bookId, 'reference')
      const page = this.getPage(bookId, pageId)
      targetVersion = page.desiredImageVersion + 1
      this.db.prepare(`UPDATE storybook_pages SET desired_image_version = ?, image_status = 'queued',
        last_error = NULL, updated_at = ? WHERE id = ?`).run(targetVersion, now(), pageId)
    } else if (operation === 'translation') {
      if (!pageId) conflict('翻译任务必须指定页面')
      const page = this.getPage(bookId, pageId)
      targetVersion = page.textRevision
    } else if (operation === 'narration') {
      if (!pageId) conflict('朗读任务必须指定页面')
      const page = this.getPage(bookId, pageId)
      targetVersion = page.textRevision
    } else throw new StorybookError('不支持的童话书任务')
    return { targetVersion, inputRevision: book.revision, planRevision: book.planRevision, characterVersion: character.referenceVersion, characterId: character.id }
  }

  linkTask(link: Omit<StorybookTaskLink, 'appliedAt'>): void {
    this.transaction(() => {
      this.requireBook(link.bookId)
      const character = this.getCharacter(link.bookId)
      if (link.characterId !== null && link.characterId !== character.id) missing()
      if (link.pageId !== null) this.getPage(link.bookId, link.pageId)
      const pageScoped = link.operation === 'illustration' || link.operation === 'translation' || link.operation === 'narration'
      if (!['character', 'plan', 'illustration', 'translation', 'narration'].includes(link.operation)
        || (pageScoped ? !link.pageId : link.pageId !== null)
        || (link.operation === 'character' && !link.characterId)
        || ![link.inputRevision, link.targetVersion].every((n) => Number.isSafeInteger(n) && n > 0)
        || ![link.planRevision, link.characterVersion].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new StorybookError('任务关联参数不合法')
      const task = this.db.prepare('SELECT kind FROM tasks WHERE id = ?').get(link.taskId) as { kind: string } | undefined
      if (!task) missing()
      const expectedKind = link.operation === 'plan' || link.operation === 'translation' ? 'text' : link.operation === 'narration' ? 'audio' : 'image'
      if (task.kind !== expectedKind) throw new StorybookError('任务类型不匹配')
      const old = this.getTaskLink(link.taskId)
      if (old) {
        if (Object.entries(link).every(([key, value]) => old[key as keyof StorybookTaskLink] === value)) return
        conflict('任务已关联其他目标')
      }
      if (!this.isTaskCurrent({ ...link, appliedAt: null })) conflict('任务目标已过期')
      this.db.prepare(`INSERT INTO storybook_task_links (task_id, book_id, page_id, character_id, operation,
        input_revision, target_version, plan_revision, character_version, created_at)
        VALUES (@taskId, @bookId, @pageId, @characterId, @operation, @inputRevision, @targetVersion,
        @planRevision, @characterVersion, @createdAt)`).run({ ...link, createdAt: now() })
    })
  }

  getTaskLink(taskId: string): StorybookTaskLink | null {
    return this.db.prepare(`SELECT ${linkColumns} FROM storybook_task_links WHERE task_id = ?`).get(taskId) as StorybookTaskLink | undefined ?? null
  }

  listTaskLinks(bookId?: string): StorybookTaskLink[] {
    return this.db.prepare(`SELECT ${linkColumns} FROM storybook_task_links
      WHERE (@bookId IS NULL OR book_id = @bookId) ORDER BY created_at, rowid`).all({ bookId: bookId ?? null }) as StorybookTaskLink[]
  }

  isTaskCurrent(link: StorybookTaskLink): boolean {
    const book = this.getBook(link.bookId)
    if (!book) return false
    if (link.operation === 'translation') {
      if (!link.pageId) return false
      const page = this.db.prepare('SELECT text_revision AS textRevision FROM storybook_pages WHERE id = ? AND book_id = ?')
        .get(link.pageId, link.bookId) as { textRevision: number } | undefined
      if (!page || page.textRevision !== link.targetVersion) return false
      const row = this.db.prepare('SELECT task_id AS taskId FROM storybook_page_translations WHERE page_id = ? AND task_id = ?')
        .get(link.pageId, link.taskId) as { taskId: string } | undefined
      return Boolean(row)
    }
    if (link.operation === 'narration') {
      if (!link.pageId) return false
      const page = this.db.prepare('SELECT text_revision AS textRevision FROM storybook_pages WHERE id = ? AND book_id = ?')
        .get(link.pageId, link.bookId) as { textRevision: number } | undefined
      if (!page) return false
      const row = this.db.prepare('SELECT language, source_text_revision AS rev FROM storybook_page_audio WHERE page_id = ? AND task_id = ?')
        .get(link.pageId, link.taskId) as { language: StorybookLanguage; rev: number } | undefined
      if (!row || row.rev !== link.targetVersion) return false
      if (row.language === 'zh-CN') return page.textRevision === link.targetVersion
      const tr = this.getTranslation(link.pageId, row.language)
      return Boolean(tr && tr.status === 'success' && tr.translationRevision === link.targetVersion)
    }
    const character = this.getCharacter(link.bookId)
    if (link.characterId !== null && link.characterId !== character.id) return false
    try {
      if (link.operation === 'character') {
        if (character.sourceAssetId !== null) this.requireImage(character.sourceAssetId, link.bookId, 'source')
        if (character.referenceAssetId !== null) this.requireImage(character.referenceAssetId, link.bookId, 'reference')
        return !character.lockedAt && character.desiredVersion === link.targetVersion && book.revision === link.inputRevision
      }
      this.requireImage(character.referenceAssetId, link.bookId, 'reference')
    } catch (error) {
      if (error instanceof StorybookError) return false
      throw error
    }
    if (!character.lockedAt || character.referenceVersion !== link.characterVersion) return false
    if (link.operation === 'plan') return book.desiredPlanVersion === link.targetVersion && book.revision === link.inputRevision
    if (link.operation !== 'illustration' || !link.pageId || book.planRevision !== link.planRevision || book.desiredPlanVersion !== book.planRevision) return false
    const page = this.db.prepare('SELECT desired_image_version AS version FROM storybook_pages WHERE id = ? AND book_id = ?')
      .get(link.pageId, link.bookId) as { version: number } | undefined
    // Other pages' edits advance book.revision, but must not discard this page's result.
    return page?.version === link.targetVersion
  }

  applyTaskResultIfCurrent(taskId: string): boolean {
    return this.transaction(() => {
      const link = this.getTaskLink(taskId)
      if (!link || link.appliedAt) return false
      const task = this.db.prepare('SELECT status, result_json AS resultJson, error_message AS errorMessage FROM tasks WHERE id = ?')
        .get(taskId) as { status: string; resultJson: string; errorMessage: string | null } | undefined
      if (!task) return false
      if (!this.isTaskCurrent(link)) { this.markApplied(taskId); return false }
      if (task.status !== 'success') {
        if (['queued', 'running', 'paused', 'failed', 'cancelled'].includes(task.status)) this.projectStatus(link, task.status, task.errorMessage)
        if (['failed', 'cancelled'].includes(task.status)) this.markApplied(taskId)
        return false
      }
      let result: {
        plan?: unknown
        images?: Array<{ id?: unknown }>
        translation?: { pageId?: unknown; language?: unknown; title?: unknown; text?: unknown }
        audio?: { assetId?: unknown; language?: unknown; voiceKey?: unknown; durationMs?: unknown }
      }
      let plan: ReturnType<typeof validateStoryPlan> | undefined
      let imageId: string | undefined
      let translationResult: { language: StorybookLanguage; title: string; text: string } | undefined
      let audioResult: { language: StorybookLanguage; voiceKey: string; assetId: string; durationMs: number } | undefined
      try {
        result = JSON.parse(task.resultJson)
        if (link.operation === 'plan') {
          plan = validateStoryPlan(result?.plan, this.requireBook(link.bookId).settings.requestedPages)
        } else if (link.operation === 'translation') {
          const tr = result?.translation
          if (!tr || tr.pageId !== link.pageId || (tr.language !== 'zh-CN' && tr.language !== 'en-US')) {
            throw new StorybookError('翻译结果缺少页标识或语言', 422)
          }
          translationResult = {
            language: tr.language,
            title: validateStorybookText(tr.title, '译文标题', 180),
            text: validateStorybookText(tr.text, '译文正文', 1600),
          }
        } else if (link.operation === 'narration') {
          const au = result?.audio
          if (!au || (au.language !== 'zh-CN' && au.language !== 'en-US') || typeof au.voiceKey !== 'string' || !au.voiceKey) {
            throw new StorybookError('语音结果缺少语言或音色指纹', 422)
          }
          this.requireAudio(au.assetId, link.bookId)
          audioResult = {
            language: au.language,
            voiceKey: au.voiceKey,
            assetId: au.assetId as string,
            durationMs: Math.max(0, Math.round(Number(au.durationMs) || 0)),
          }
        } else {
          if (!Array.isArray(result?.images) || result.images.length !== 1) throw new StorybookError('生成结果必须恰好包含一张图片', 422)
          const id = result.images[0]?.id
          this.requireImage(id, link.bookId, link.operation === 'character' ? 'reference' : 'illustration')
          imageId = id as string
        }
      } catch (error) {
        if (!(error instanceof StorybookError) && !(error instanceof SyntaxError)) throw error
        this.failResult(link, '生成结果无效或关联素材已丢失，请重新生成')
        return false
      }
      if (plan) {
        // Validate completely before deleting anything; new IDs isolate old page tasks.
        this.db.prepare('DELETE FROM storybook_pages WHERE book_id = ?').run(link.bookId)
        const insert = this.db.prepare(`INSERT INTO storybook_pages (id, book_id, page_no, page_type, title, body_text,
          visual_brief, character_ids_json, scene, composition, prompt, created_at, updated_at)
          VALUES (@id, @bookId, @pageNo, @pageType, @title, @text, @visualBrief, @characterIds,
          @scene, @composition, @prompt, @timestamp, @timestamp)`)
        for (const page of [plan.cover, ...plan.pages]) insert.run({ ...page, id: randomUUID(), bookId: link.bookId,
          pageType: page.pageNo === 0 ? 'cover' : 'story', characterIds: JSON.stringify(page.characterIds), prompt: page.visualBrief, timestamp: now() })
        this.db.prepare(`UPDATE storybooks SET title = ?, story_bible_json = ?, plan_revision = ?,
          confirmed_plan_revision = 0, updated_at = ? WHERE id = ?`).run(plan.title, JSON.stringify(plan.storyBible), link.targetVersion, now(), link.bookId)
      } else if (translationResult) {
        const existing = this.getTranslation(link.pageId!, translationResult.language)
        const nextRev = Math.max(1, (existing?.translationRevision ?? 0) + 1)
        this.db.prepare(`UPDATE storybook_page_translations SET translated_title = ?, translated_text = ?,
          translation_revision = ?, source_text_revision = ?, status = 'success', last_error = NULL, updated_at = ?
          WHERE page_id = ? AND language = ? AND task_id = ?`)
          .run(translationResult.title, translationResult.text, nextRev, link.targetVersion, now(), link.pageId, translationResult.language, taskId)
        this.db.prepare(`UPDATE storybook_page_audio SET status = 'stale', updated_at = ?
          WHERE page_id = ? AND language = ? AND status = 'success'`).run(now(), link.pageId, translationResult.language)
      } else if (audioResult) {
        this.db.prepare(`UPDATE storybook_page_audio SET audio_asset_id = ?, duration_ms = ?, source_text_revision = ?,
          status = 'success', last_error = NULL, updated_at = ?
          WHERE page_id = ? AND language = ? AND voice_key = ? AND task_id = ?`)
          .run(audioResult.assetId, audioResult.durationMs, link.targetVersion, now(), link.pageId, audioResult.language, audioResult.voiceKey, taskId)
      } else if (link.operation === 'character') {
        this.db.prepare('UPDATE storybook_characters SET reference_asset_id = ?, updated_at = ? WHERE id = ?')
          .run(imageId, now(), link.characterId)
      } else {
        const currentPage = this.getPage(link.bookId, link.pageId!)
        if (currentPage.imageAssetId && currentPage.imageAssetId !== imageId) {
          this.snapshotPageRevision(currentPage)
        }
        this.db.prepare(`UPDATE storybook_pages SET image_asset_id = ?, image_revision = ?, generated_character_version = ?,
          image_status = 'success', last_error = NULL, updated_at = ? WHERE id = ? AND book_id = ?`)
          .run(imageId, link.targetVersion, link.characterVersion, now(), link.pageId, link.bookId)
      }
      this.markApplied(taskId)
      return true
    })
  }

  reconcilePendingTasks(): void {
    this.transaction(() => {
      const links = this.db.prepare(`SELECT ${linkColumns} FROM storybook_task_links WHERE applied_at IS NULL ORDER BY created_at, rowid`).all() as StorybookTaskLink[]
      for (const link of links) this.applyTaskResultIfCurrent(link.taskId)
      const pages = this.db.prepare(`SELECT p.id, p.book_id AS bookId FROM storybook_pages p
        JOIN storybooks b ON b.id = p.book_id
        LEFT JOIN assets a ON a.id = p.image_asset_id AND a.kind = 'image' AND a.deleted_at IS NULL
          AND a.private_book_id = p.book_id AND a.private_purpose = 'illustration'
        WHERE b.deleted_at IS NULL AND p.image_status = 'success' AND a.id IS NULL`).all() as Array<{ id: string; bookId: string }>
      for (const page of pages) {
        this.db.prepare(`UPDATE storybook_pages SET image_status = 'failed', last_error = '图片素材已丢失，请重新生成', updated_at = ? WHERE id = ?`).run(now(), page.id)
      }
      const characters = this.db.prepare(`SELECT c.book_id AS bookId FROM storybook_characters c
        JOIN storybooks b ON b.id = c.book_id
        LEFT JOIN assets a ON a.id = c.reference_asset_id AND a.kind = 'image' AND a.deleted_at IS NULL
          AND a.private_book_id = c.book_id AND a.private_purpose = 'reference'
        WHERE b.deleted_at IS NULL AND c.locked_at IS NOT NULL AND a.id IS NULL`).all() as Array<{ bookId: string }>
      for (const character of characters) {
        this.db.prepare(`UPDATE storybook_characters SET locked_at = NULL, reference_asset_id = NULL,
          desired_version = desired_version + 1, updated_at = ? WHERE book_id = ?`).run(now(), character.bookId)
        this.invalidatePlan(character.bookId)
      }
    })
  }

  private snapshotPageRevision(page: StorybookPageRecord): void {
    const { maxNo } = this.db.prepare('SELECT COALESCE(MAX(revision_no), 0) AS maxNo FROM storybook_page_revisions WHERE page_id = ?').get(page.id) as { maxNo: number }
    this.db.prepare(`INSERT INTO storybook_page_revisions (id, book_id, page_id, revision_no, title, body_text,
      visual_brief, prompt, image_asset_id, character_version, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        randomUUID(), page.bookId, page.id, maxNo + 1, page.title, page.text,
        page.visualBrief, page.prompt, page.imageAssetId, page.generatedCharacterVersion, now(),
      )
    // Retain at most MAX_PAGE_REVISIONS per page to bound storage growth.
    this.db.prepare(`DELETE FROM storybook_page_revisions WHERE page_id = ? AND revision_no NOT IN (
      SELECT revision_no FROM storybook_page_revisions WHERE page_id = ? ORDER BY revision_no DESC LIMIT ?
    )`).run(page.id, page.id, MAX_PAGE_REVISIONS)
  }

  private requireBook(bookId: string): StorybookRecord { return this.getBook(bookId) ?? missing() }

  private requireRevision(bookId: string, expectedRevision: number): StorybookRecord {
    const book = this.requireBook(bookId)
    if (!Number.isSafeInteger(expectedRevision) || book.revision !== expectedRevision) conflict('作品已更新，请刷新后重试')
    return book
  }

  private bumpRevision(bookId: string): StorybookRecord {
    this.db.prepare('UPDATE storybooks SET revision = revision + 1, updated_at = ? WHERE id = ?').run(now(), bookId)
    return this.requireBook(bookId)
  }

  private invalidatePlan(bookId: string): void {
    this.db.prepare(`UPDATE storybooks SET desired_plan_version = desired_plan_version + 1, confirmed_plan_revision = 0 WHERE id = ?`).run(bookId)
    this.db.prepare(`UPDATE storybook_pages SET desired_image_version = desired_image_version + 1,
      image_status = CASE WHEN image_asset_id IS NULL THEN 'idle' ELSE 'stale' END, last_error = NULL, updated_at = ? WHERE book_id = ?`).run(now(), bookId)
  }

  private requireImage(id: unknown, bookId: string, purpose: PrivateAssetPurpose): void {
    if (typeof id !== 'string' || !id || id.length > 200
      || !this.db.prepare(`SELECT 1 FROM assets WHERE id = ? AND kind = 'image' AND deleted_at IS NULL
        AND private_book_id = ? AND private_purpose = ?`).get(id, bookId, purpose)) {
      throw new StorybookError('图片素材不存在、已删除或不属于本书指定用途', 422, 'storybook_missing_asset')
    }
  }

  private requireAudio(id: unknown, bookId: string): void {
    if (typeof id !== 'string' || !id || id.length > 200
      || !this.db.prepare(`SELECT 1 FROM assets WHERE id = ? AND kind = 'file' AND deleted_at IS NULL
        AND private_book_id = ? AND private_purpose = 'audio'`).get(id, bookId)) {
      throw new StorybookError('音频素材不存在、已删除或不属于本书', 422, 'storybook_missing_audio')
    }
  }

  private invalidateTextDependents(pageId: string, sourceLanguage: StorybookLanguage): void {
    const timestamp = now()
    this.db.prepare(`UPDATE storybook_page_translations SET status = 'stale', updated_at = ?
      WHERE page_id = ? AND status = 'success'`).run(timestamp, pageId)
    this.db.prepare(`UPDATE storybook_page_audio SET status = 'stale', updated_at = ?
      WHERE page_id = ? AND language = ? AND status = 'success'`).run(timestamp, pageId, sourceLanguage)
  }

  private projectStatus(link: StorybookTaskLink, status: string, error: string | null): void {
    if (link.operation === 'illustration') {
      this.db.prepare('UPDATE storybook_pages SET image_status = ?, last_error = ?, updated_at = ? WHERE id = ? AND book_id = ?')
        .run(status, error, now(), link.pageId, link.bookId)
    } else if (link.operation === 'translation') {
      this.db.prepare('UPDATE storybook_page_translations SET status = ?, last_error = ?, updated_at = ? WHERE page_id = ? AND task_id = ?')
        .run(status, error, now(), link.pageId, link.taskId)
    } else if (link.operation === 'narration') {
      this.db.prepare('UPDATE storybook_page_audio SET status = ?, last_error = ?, updated_at = ? WHERE page_id = ? AND task_id = ?')
        .run(status, error, now(), link.pageId, link.taskId)
    }
  }

  private markApplied(taskId: string): void {
    this.db.prepare('UPDATE storybook_task_links SET applied_at = ? WHERE task_id = ? AND applied_at IS NULL').run(now(), taskId)
  }

  private failResult(link: StorybookTaskLink, message: string): void {
    this.db.prepare(`UPDATE tasks SET status = 'failed', error_code = 'storybook_invalid_result', error_message = ?,
      finished_at = ? WHERE id = ? AND status = 'success'`).run(message, now(), link.taskId)
    this.projectStatus(link, 'failed', message)
    this.markApplied(link.taskId)
  }
}
