import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultStorybookSettings } from '../../shared/storybook/presets'
import type { StoryPlan, StorybookOperation, StorybookTaskLink } from '../../shared/storybook/types'
import { migrateDatabase, getSchemaVersion, latestSchemaVersion } from './migrations'
import type { PrivateAssetPurpose } from './assetRepository'
import { StorybookRepository } from './StorybookRepository'
import { TaskRepository } from './taskRepository'

const databases: Database.Database[] = []
const roots: string[] = []
afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function open(path?: string) {
  if (!path) {
    const root = mkdtempSync(join(tmpdir(), 'paipiange-storybook-'))
    roots.push(root)
    path = join(root, 'test.sqlite')
  }
  const db = new Database(path)
  databases.push(db)
  db.pragma('foreign_keys = ON')
  migrateDatabase(db)
  const repo = new StorybookRepository(db)
  const tasks = new TaskRepository(db)
  const revision = (bookId: string) => repo.getBook(bookId)!.revision
  const asset = (bookId: string, purpose: PrivateAssetPurpose, kind = 'image') => {
    const id = randomUUID()
    db.prepare(`INSERT INTO assets (id, kind, name, mime_type, private_book_id, private_purpose, created_at)
      VALUES (?, ?, 'synthetic', 'image/png', ?, ?, ?)`).run(id, kind, bookId, purpose, new Date().toISOString())
    return id
  }
  const create = () => repo.createBook({ ...defaultStorybookSettings, requestedPages: 8 })
  const schedule = (bookId: string, operation: StorybookOperation, pageId?: string): StorybookTaskLink => repo.transaction(() => {
    const target = repo.reserveTarget(bookId, operation, pageId)
    const task = tasks.start({ kind: operation === 'plan' ? 'text' : 'image' })
    repo.linkTask({ ...target, taskId: task.id, bookId, operation, pageId: pageId ?? null })
    return repo.getTaskLink(task.id)!
  })
  const locked = (bookId: string) => {
    const id = asset(bookId, 'reference')
    repo.saveCharacter(bookId, revision(bookId), { referenceAssetId: id })
    return repo.lockCharacter(bookId, revision(bookId), id)
  }
  const planned = (bookId: string) => {
    locked(bookId)
    const task = schedule(bookId, 'plan')
    tasks.markSuccess(task.taskId, { plan: makePlan() })
    expect(repo.applyTaskResultIfCurrent(task.taskId)).toBe(true)
    const book = repo.getBook(bookId)!
    repo.confirmPlan(bookId, book.revision, book.planRevision)
    return repo.getPages(bookId)
  }
  return { db, repo, tasks, path, asset, revision, create, schedule, locked, planned }
}

function makePlan(): StoryPlan {
  const page = { pageNo: 0, title: '云朵花园', text: '小星为花园里的小花浇水。', visualBrief: '小星在花园中拿着黄色水壶', characterIds: ['hero'], scene: 'garden', composition: 'medium' }
  return {
    schemaVersion: 1, title: '云朵花园', summary: '虚构伙伴们一起照顾花园。',
    storyBible: { style: 'watercolor', palette: ['warm yellow'], characters: [{ id: 'hero', name: '小星', appearance: '黄色外套和蓝裤子' }], continuityRules: ['保持服装一致'] },
    cover: { ...page }, pages: Array.from({ length: 8 }, (_, i) => ({ ...page, pageNo: i + 1 })),
  }
}

describe('storybook v9 migration', () => {
  it('upgrades a genuine v8 schema without losing legacy tables or records and enforces foreign keys', () => {
    const { db, path } = open()
    // Remove v9+ additions to reconstruct the full v8 schema, not a mock database.
    db.exec(`DROP TABLE IF EXISTS storybook_reader_state;
      DROP TABLE IF EXISTS storybook_page_audio;
      DROP TABLE IF EXISTS storybook_page_translations;
      DROP TABLE IF EXISTS storybook_exports;
      DROP TABLE IF EXISTS storybook_page_revisions;
      DROP INDEX idx_assets_private_book;
      ALTER TABLE assets DROP COLUMN private_purpose;
      ALTER TABLE assets DROP COLUMN private_book_id;
      DROP TABLE storybook_task_links; DROP TABLE storybook_pages;
      DROP TABLE storybook_characters; DROP TABLE storybooks;
      PRAGMA user_version = 8;`)
    db.exec(`INSERT INTO creations (id, type, title, created_at, updated_at) VALUES ('old-creation', 'article', '匿名草稿', 'time', 'time');
      INSERT INTO tasks (id, kind, status, creation_id, created_at) VALUES ('old-task', 'text', 'success', 'old-creation', 'time');
      INSERT INTO templates (id, category, name, prompt_template, created_at, updated_at) VALUES ('old-template', 'article', '匿名模板', 'fiction', 'time', 'time');
      INSERT INTO publish_items (id, creation_id, platform, created_at, updated_at) VALUES ('old-publish', 'old-creation', 'test', 'time', 'time');
      INSERT INTO publish_attempts (id, publish_item_id, platform, action, status, started_at, created_at) VALUES ('old-attempt', 'old-publish', 'test', 'draft', 'success', 'time', 'time');
      INSERT INTO publish_versions (id, publish_item_id, version_no, created_at) VALUES ('old-version', 'old-publish', 1, 'time');
      INSERT INTO assets (id, kind, name, mime_type, created_at) VALUES ('old-asset', 'image', 'synthetic', 'image/png', 'time');`)
    const legacy = ['creations', 'tasks', 'templates', 'publish_items', 'publish_attempts', 'publish_versions']
    const snapshots = legacy.map((table) => db.prepare(`SELECT * FROM ${table}`).all())
    db.close()
    const upgraded = open(path)
    expect(getSchemaVersion(upgraded.db)).toBe(latestSchemaVersion)
    legacy.forEach((table, i) => expect(upgraded.db.prepare(`SELECT * FROM ${table}`).all()).toEqual(snapshots[i]))
    expect(upgraded.db.prepare('SELECT private_book_id, private_purpose FROM assets').get()).toEqual({ private_book_id: null, private_purpose: null })
    const book = upgraded.create()
    expect(() => upgraded.db.prepare('UPDATE assets SET private_book_id = ?').run('missing')).toThrow(/FOREIGN KEY/)
    upgraded.db.prepare("UPDATE assets SET private_book_id = ?, private_purpose = 'source'").run(book.id)
    expect(() => upgraded.db.prepare("UPDATE assets SET private_purpose = 'other'").run()).toThrow(/CHECK/)
    expect(() => upgraded.db.prepare('DELETE FROM storybooks WHERE id = ?').run(book.id)).toThrow(/FOREIGN KEY/)
    expect(() => upgraded.db.prepare("UPDATE storybook_characters SET reference_asset_id = 'missing'").run()).toThrow(/FOREIGN KEY/)
    expect(() => upgraded.db.prepare("INSERT INTO storybook_characters (id, book_id, created_at, updated_at) VALUES ('extra', ?, 'time', 'time')").run(book.id)).toThrow(/UNIQUE/)
    const pages = upgraded.planned(book.id)
    expect(() => upgraded.db.prepare("UPDATE storybook_pages SET book_id = 'missing' WHERE id = ?").run(pages[0].id)).toThrow(/FOREIGN KEY/)
    expect(() => upgraded.db.prepare("UPDATE storybook_pages SET page_no = 2 WHERE id = ?").run(pages[0].id)).toThrow(/CHECK|UNIQUE/)
    expect(() => upgraded.db.prepare("UPDATE storybook_task_links SET task_id = 'missing'").run()).toThrow(/FOREIGN KEY/)
    expect(upgraded.db.pragma('foreign_key_check')).toEqual([])
    migrateDatabase(upgraded.db)
    expect(upgraded.repo.getCharacter(book.id).bookId).toBe(book.id)
  })
})

describe('StorybookRepository persistence and edits', () => {
  it('reopens two independent books, characters and complete plans', () => {
    const h = open()
    const a = h.create()
    const b = h.repo.createBook({ ...defaultStorybookSettings, protagonistName: '小云', requestedPages: 8 })
    const aPages = h.planned(a.id)
    const bPages = h.planned(b.id)
    const aCharacter = h.repo.getCharacter(a.id)
    h.db.close()
    const reopened = open(h.path)
    expect(reopened.repo.listBooks().total).toBe(2)
    expect(reopened.repo.getCharacter(a.id)).toEqual(aCharacter)
    expect(reopened.repo.getPages(a.id)).toEqual(aPages)
    expect(reopened.repo.getPages(b.id)).toEqual(bPages)
    expect(new Set([...aPages, ...bPages].map((p) => p.id)).size).toBe(18)
    expect(reopened.repo.listBooks(1, 1).items).toHaveLength(1)
    expect(reopened.repo.listBooks(20, 0, '花园').total).toBe(2)
    expect(reopened.repo.listBooks(20, 0, '%').total).toBe(0)
  })

  it('uses 409 optimistic locking and preserves data on ownership failures', () => {
    const h = open()
    const a = h.create()
    const b = h.create()
    const pages = h.planned(a.id)
    const current = h.repo.getBook(a.id)!
    expect(() => h.repo.updateBook(a.id, a.revision, a.settings)).toThrow(expect.objectContaining({ status: 409 }))
    expect(() => h.repo.getPage(b.id, pages[0].id)).toThrow(expect.objectContaining({ status: 404 }))
    expect(() => h.repo.updatePagePrompt(b.id, pages[0].id, b.revision, '花园中的云朵')).toThrow(expect.objectContaining({ status: 404 }))
    expect(h.repo.getBook(a.id)).toEqual(current)
    expect(() => h.repo.saveCharacter(b.id, b.revision, { referenceAssetId: h.asset(b.id, 'reference', 'file') })).toThrow()
    expect(() => h.repo.saveCharacter(b.id, b.revision, { sourceAssetId: 'missing' })).toThrow()
    const source = h.asset(b.id, 'source')
    h.db.prepare('UPDATE assets SET deleted_at = ? WHERE id = ?').run('deleted', source)
    expect(() => h.repo.saveCharacter(b.id, b.revision, { sourceAssetId: source })).toThrow()
  })

  it('rejects foreign, public and wrong-purpose assets without changing character or revision', () => {
    const h = open()
    const a = h.create()
    const b = h.create()
    const publicImage = h.asset(a.id, 'reference')
    h.db.prepare('UPDATE assets SET private_book_id = NULL, private_purpose = NULL WHERE id = ?').run(publicImage)
    for (const referenceAssetId of [h.asset(b.id, 'reference'), h.asset(a.id, 'source'), h.asset(a.id, 'illustration'), publicImage]) {
      expect(() => h.repo.saveCharacter(a.id, a.revision, { referenceAssetId })).toThrow(expect.objectContaining({ status: 422 }))
    }
    for (const sourceAssetId of [h.asset(b.id, 'source'), h.asset(a.id, 'reference'), publicImage]) {
      expect(() => h.repo.saveCharacter(a.id, a.revision, { sourceAssetId })).toThrow(expect.objectContaining({ status: 422 }))
    }
    expect(h.repo.getCharacter(a.id)).toMatchObject({ referenceAssetId: null, sourceAssetId: null })
    expect(h.revision(a.id)).toBe(a.revision)
  })

  it('validates locking, explicit unlock, consent reset and stale images after character changes', () => {
    const h = open()
    const book = h.create()
    const pages = h.planned(book.id)
    const task = h.schedule(book.id, 'illustration', pages[0].id)
    const image = h.asset(book.id, 'illustration')
    h.tasks.markSuccess(task.taskId, { images: [{ id: image }] })
    h.repo.applyTaskResultIfCurrent(task.taskId)
    expect(() => h.repo.updateBook(book.id, h.revision(book.id), { ...book.settings, description: '虚构蓝色外套' })).toThrow(/解锁/)
    expect(() => h.repo.saveCharacter(book.id, h.revision(book.id), { referenceAssetId: h.asset(book.id, 'reference') })).toThrow(/解锁/)
    const pending = h.schedule(book.id, 'illustration', pages[1].id)
    h.repo.unlockCharacter(book.id, h.revision(book.id))
    expect(h.repo.getPage(book.id, pages[0].id)).toMatchObject({ imageAssetId: image, imageStatus: 'stale' })
    expect(h.repo.isTaskCurrent(pending)).toBe(false)
    h.repo.saveConsent(book.id, h.revision(book.id), { guardian: true, text: true, image: true, photo: false, textConfigKey: 'text', imageConfigKey: 'image' })
    const updated = h.repo.updateBook(book.id, h.revision(book.id), { ...book.settings, description: '虚构蓝色外套' })
    expect(updated.consent).toBeNull()
    expect(h.repo.getCharacter(book.id)).toMatchObject({ referenceAssetId: null, lockedAt: null, description: '虚构蓝色外套' })
    const reference = h.asset(book.id, 'reference')
    h.repo.saveCharacter(book.id, updated.revision, { referenceAssetId: reference })
    expect(() => h.repo.lockCharacter(book.id, h.revision(book.id), h.asset(book.id, 'reference'))).toThrow(/当前/)
    h.repo.lockCharacter(book.id, h.revision(book.id), reference)
    expect(h.repo.getCharacter(book.id).referenceVersion).toBe(2)
    expect(() => h.repo.confirmPlan(book.id, h.revision(book.id), updated.planRevision)).toThrow()
  })

  it('can remove the original photo after locking without invalidating canonical illustrations', () => {
    const h = open()
    const book = h.create()
    h.repo.saveCharacter(book.id, h.revision(book.id), { sourceAssetId: h.asset(book.id, 'source') })
    const pages = h.planned(book.id)
    const reference = h.repo.getCharacter(book.id)
    const task = h.schedule(book.id, 'illustration', pages[0].id)
    const before = h.repo.getBook(book.id)!
    h.repo.saveCharacter(book.id, before.revision, { sourceAssetId: null })
    expect(h.repo.getCharacter(book.id)).toMatchObject({ sourceAssetId: null, referenceAssetId: reference.referenceAssetId, referenceVersion: reference.referenceVersion, lockedAt: reference.lockedAt })
    expect(h.repo.getBook(book.id)?.confirmedPlanRevision).toBe(before.confirmedPlanRevision)
    expect(h.repo.isTaskCurrent(task)).toBe(true)
  })

  it('edits one prompt, clears confirmation and preserves the previous illustration', () => {
    const h = open()
    const book = h.create()
    const [page] = h.planned(book.id)
    const link = h.schedule(book.id, 'illustration', page.id)
    const image = h.asset(book.id, 'illustration')
    h.tasks.markSuccess(link.taskId, { images: [{ id: image }] })
    h.repo.applyTaskResultIfCurrent(link.taskId)
    const before = h.repo.getPage(book.id, page.id)
    expect(() => h.repo.updatePagePrompt(book.id, page.id, h.revision(book.id), '画'.repeat(4001))).toThrow()
    const updated = h.repo.updatePagePrompt(book.id, page.id, h.revision(book.id), '新的花园构图')
    expect(updated.confirmedPlanRevision).toBe(0)
    expect(h.repo.getPage(book.id, page.id)).toMatchObject({ prompt: '新的花园构图', imageAssetId: image, imageStatus: 'stale', desiredImageVersion: before.desiredImageVersion + 1 })
    expect(() => h.schedule(book.id, 'illustration', page.id)).toThrow()
    h.repo.confirmPlan(book.id, updated.revision, updated.planRevision)
    expect(h.schedule(book.id, 'illustration', page.id).targetVersion).toBe(before.desiredImageVersion + 2)
  })
})

describe('StorybookRepository queue transactions and recovery', () => {
  it('reserves, enqueues and links atomically, including rollback on wrong ownership', () => {
    const h = open()
    const a = h.create()
    const b = h.create()
    expect(() => h.repo.reserveTarget(a.id, 'character')).toThrow(/事务/)
    const desired = h.repo.getCharacter(a.id).desiredVersion
    expect(() => h.repo.transaction(() => {
      const target = h.repo.reserveTarget(a.id, 'character')
      const task = h.tasks.enqueue({ kind: 'image', clientRequestId: 'synthetic-request', queuePayload: {} })
      h.repo.linkTask({ ...target, bookId: a.id, taskId: task.id, operation: 'character', pageId: null, characterId: h.repo.getCharacter(b.id).id })
    })).toThrow(expect.objectContaining({ status: 404 }))
    expect(h.tasks.getByClientRequestId('synthetic-request')).toBeNull()
    expect(h.repo.getCharacter(a.id).desiredVersion).toBe(desired)
    const task = h.schedule(a.id, 'character')
    const { appliedAt: _, ...link } = task
    h.repo.linkTask(link)
    expect(h.repo.listTaskLinks(a.id)).toHaveLength(1)
    expect(() => h.repo.linkTask({ ...link, bookId: b.id })).toThrow()
    const pages = h.planned(b.id)
    expect(() => h.schedule(a.id, 'plan')).toThrow(/锁定/)
    expect(() => h.schedule(b.id, 'character')).toThrow(/锁定/)
    expect(() => h.repo.transaction(() => h.repo.linkTask({ ...link, pageId: pages[0].id, operation: 'illustration' }))).toThrow(expect.objectContaining({ status: 404 }))
  })

  it('binds only true successes, never auto-locks character output and rejects late or duplicate results', () => {
    const h = open()
    const book = h.create()
    const old = h.schedule(book.id, 'character')
    const current = h.schedule(book.id, 'character')
    expect(h.repo.applyTaskResultIfCurrent(current.taskId)).toBe(false)
    const image = h.asset(book.id, 'reference')
    h.tasks.markSuccess(current.taskId, { images: [{ id: image }] })
    expect(h.repo.applyTaskResultIfCurrent(current.taskId)).toBe(true)
    expect(h.repo.applyTaskResultIfCurrent(current.taskId)).toBe(false)
    h.tasks.markSuccess(old.taskId, { images: [{ id: h.asset(book.id, 'reference') }] })
    expect(h.repo.applyTaskResultIfCurrent(old.taskId)).toBe(false)
    expect(h.repo.getTaskLink(old.taskId)?.appliedAt).toBeTruthy()
    expect(h.repo.getCharacter(book.id)).toMatchObject({ referenceAssetId: image, lockedAt: null, referenceVersion: 0 })
    const invalidatedByEdit = h.schedule(book.id, 'character')
    h.repo.updateBook(book.id, h.revision(book.id), { ...book.settings, customTheme: '云朵花园' })
    expect(h.repo.isTaskCurrent(invalidatedByEdit)).toBe(false)
  })

  it('rejects wrong-owner, wrong-purpose and multiple-image task results', () => {
    for (const operation of ['character', 'illustration'] as const) {
      const h = open()
      const a = h.create()
      const b = h.create()
      const page = operation === 'illustration' ? h.planned(a.id)[0] : undefined
      const purpose = operation === 'character' ? 'reference' : 'illustration'
      const good = h.asset(a.id, purpose)
      const invalidResults = [
        [{ id: h.asset(b.id, purpose) }],
        [{ id: h.asset(a.id, 'source') }],
        [{ id: good }, { id: good }],
        [],
      ]
      for (const images of invalidResults) {
        const task = h.schedule(a.id, operation, page?.id)
        h.tasks.markSuccess(task.taskId, { images })
        expect(h.repo.applyTaskResultIfCurrent(task.taskId)).toBe(false)
        expect(h.tasks.getById(task.taskId)).toMatchObject({ status: 'failed', errorCode: 'storybook_invalid_result' })
        expect(h.repo.getTaskLink(task.taskId)?.appliedAt).toBeTruthy()
      }
      if (page) expect(h.repo.getPage(a.id, page.id).imageAssetId).toBeNull()
      else expect(h.repo.getCharacter(a.id).referenceAssetId).toBeNull()
    }
  })

  it('invalidates in-flight illustrations before replacing page rows', () => {
    const h = open()
    const book = h.create()
    const [page] = h.planned(book.id)
    const pending = h.schedule(book.id, 'illustration', page.id)
    const replacement = h.schedule(book.id, 'plan')
    expect(h.repo.isTaskCurrent(pending)).toBe(false)
    h.tasks.markSuccess(pending.taskId, { images: [{ id: h.asset(book.id, 'illustration') }] })
    expect(h.repo.applyTaskResultIfCurrent(pending.taskId)).toBe(false)
    expect(h.repo.getPage(book.id, page.id)).toMatchObject({ imageAssetId: null, imageStatus: 'idle' })
    h.tasks.markSuccess(replacement.taskId, { plan: makePlan() })
    expect(h.repo.applyTaskResultIfCurrent(replacement.taskId)).toBe(true)
    expect(h.repo.getPages(book.id).every((next) => next.id !== page.id)).toBe(true)
  })

  it('preserves the prior complete plan on invalid JSON/schema, replaces valid plans with new page IDs', () => {
    const h = open()
    const book = h.create()
    const pages = h.planned(book.id)
    const illustration = h.schedule(book.id, 'illustration', pages[0].id)
    h.tasks.markSuccess(illustration.taskId, { images: [{ id: h.asset(book.id, 'illustration') }] })
    h.repo.applyTaskResultIfCurrent(illustration.taskId)
    const before = h.repo.getPages(book.id)
    const previous = h.repo.getBook(book.id)!
    const invalid = h.schedule(book.id, 'plan')
    h.tasks.markSuccess(invalid.taskId, { plan: { ...makePlan(), pages: [] } })
    expect(h.repo.applyTaskResultIfCurrent(invalid.taskId)).toBe(false)
    expect(h.tasks.getById(invalid.taskId)?.status).toBe('failed')
    expect(h.repo.getPages(book.id)).toEqual(before)
    expect(h.repo.getBook(book.id)?.planRevision).toBe(previous.planRevision)
    expect(h.repo.getBook(book.id)?.storyBible).toEqual(previous.storyBible)
    const brokenJson = h.schedule(book.id, 'plan')
    h.db.prepare("UPDATE tasks SET status = 'success', result_json = '{' WHERE id = ?").run(brokenJson.taskId)
    expect(h.repo.applyTaskResultIfCurrent(brokenJson.taskId)).toBe(false)
    expect(h.repo.getPages(book.id)).toEqual(before)
    const next = h.schedule(book.id, 'plan')
    h.tasks.markSuccess(next.taskId, { plan: makePlan() })
    expect(h.repo.applyTaskResultIfCurrent(next.taskId)).toBe(true)
    const after = h.repo.getPages(book.id)
    expect(after).toHaveLength(9)
    expect(after.every((page) => !before.some((old) => old.id === page.id))).toBe(true)
    expect(after[0]).toMatchObject({ pageNo: 0, pageType: 'cover', prompt: makePlan().cover.visualBrief })
    expect(h.repo.getBook(book.id)).toMatchObject({ planRevision: next.targetVersion, confirmedPlanRevision: 0 })
    expect(() => h.repo.confirmPlan(book.id, h.revision(book.id), previous.planRevision)).toThrow()
  })

  it('ignores late plan results and invalidates plan tasks on input or character version changes', () => {
    const h = open()
    const book = h.create()
    h.locked(book.id)
    const old = h.schedule(book.id, 'plan')
    const current = h.schedule(book.id, 'plan')
    h.tasks.markSuccess(current.taskId, { plan: { ...makePlan(), title: '新的云朵花园' } })
    expect(h.repo.applyTaskResultIfCurrent(current.taskId)).toBe(true)
    const snapshot = h.repo.getPages(book.id)
    h.tasks.markSuccess(old.taskId, { plan: makePlan() })
    expect(h.repo.applyTaskResultIfCurrent(old.taskId)).toBe(false)
    expect(h.repo.getPages(book.id)).toEqual(snapshot)
    expect(h.repo.getBook(book.id)?.title).toBe('新的云朵花园')
    const pending = h.schedule(book.id, 'plan')
    h.repo.updateBook(book.id, h.revision(book.id), { ...book.settings, theme: 'ocean-adventure' })
    expect(h.repo.isTaskCurrent(pending)).toBe(false)
    const next = h.schedule(book.id, 'plan')
    h.repo.unlockCharacter(book.id, h.revision(book.id))
    const character = h.repo.getCharacter(book.id)
    h.repo.lockCharacter(book.id, h.revision(book.id), character.referenceAssetId!)
    expect(h.repo.isTaskCurrent(next)).toBe(false)
  })

  it('revokes in-flight illustration targets when consent is withdrawn', () => {
    const h = open()
    const book = h.create()
    const pages = h.planned(book.id)
    const consent = { guardian: true, text: true, image: true, photo: false, textConfigKey: 'text', imageConfigKey: 'image' }
    h.repo.saveConsent(book.id, h.revision(book.id), consent)
    const task = h.schedule(book.id, 'illustration', pages[0].id)
    h.repo.saveConsent(book.id, h.revision(book.id), { ...consent, image: false })
    expect(h.repo.isTaskCurrent(task)).toBe(false)
    h.tasks.markSuccess(task.taskId, { images: [{ id: h.asset(book.id, 'illustration') }] })
    expect(h.repo.applyTaskResultIfCurrent(task.taskId)).toBe(false)
    expect(h.repo.getPage(book.id, pages[0].id).imageAssetId).toBeNull()
  })

  it('does not advance book revision for progress or discard other pages after an edit', () => {
    const h = open()
    const book = h.create()
    const pages = h.planned(book.id)
    const revision = h.revision(book.id)
    const a = h.schedule(book.id, 'illustration', pages[0].id)
    const b = h.schedule(book.id, 'illustration', pages[1].id)
    h.repo.reconcilePendingTasks()
    expect(h.repo.getPage(book.id, pages[1].id).imageStatus).toBe('running')
    expect(h.revision(book.id)).toBe(revision)
    h.repo.updatePagePrompt(book.id, pages[0].id, revision, '新的花园场景')
    const image = h.asset(book.id, 'illustration')
    h.tasks.markSuccess(a.taskId, { images: [{ id: h.asset(book.id, 'illustration') }] })
    h.tasks.markSuccess(b.taskId, { images: [{ id: image }] })
    expect(h.repo.applyTaskResultIfCurrent(a.taskId)).toBe(false)
    expect(h.repo.applyTaskResultIfCurrent(b.taskId)).toBe(true)
    expect(h.repo.getPage(book.id, pages[1].id)).toMatchObject({ imageAssetId: image, imageStatus: 'success' })
    expect(h.revision(book.id)).toBe(revision + 1)
  })

  it('projects failure/cancellation only onto the current target and keeps the old image', () => {
    const h = open()
    const book = h.create()
    const [page] = h.planned(book.id)
    const first = h.schedule(book.id, 'illustration', page.id)
    const image = h.asset(book.id, 'illustration')
    h.tasks.markSuccess(first.taskId, { images: [{ id: image }] })
    h.repo.applyTaskResultIfCurrent(first.taskId)
    const stale = h.schedule(book.id, 'illustration', page.id)
    const failed = h.schedule(book.id, 'illustration', page.id)
    h.tasks.markFailed(failed.taskId, 'upstream', '合成测试失败')
    h.repo.applyTaskResultIfCurrent(failed.taskId)
    expect(h.repo.getPage(book.id, page.id)).toMatchObject({ imageAssetId: image, imageStatus: 'failed', lastError: '合成测试失败' })
    h.tasks.markSuccess(stale.taskId, { images: [{ id: h.asset(book.id, 'illustration') }] })
    h.repo.applyTaskResultIfCurrent(stale.taskId)
    expect(h.repo.getPage(book.id, page.id).imageAssetId).toBe(image)
    const cancelled = h.schedule(book.id, 'illustration', page.id)
    h.tasks.markCancelled(cancelled.taskId)
    h.repo.reconcilePendingTasks()
    expect(h.repo.getPage(book.id, page.id)).toMatchObject({ imageAssetId: image, imageStatus: 'cancelled' })
    expect(h.repo.getTaskLink(cancelled.taskId)?.appliedAt).toBeTruthy()
  })

  it('recovers unapplied successes after reopen and detects missing or deleted images idempotently', () => {
    const h = open()
    const book = h.create()
    const pages = h.planned(book.id)
    const good = h.schedule(book.id, 'illustration', pages[0].id)
    const bad = h.schedule(book.id, 'illustration', pages[1].id)
    const deleted = h.schedule(book.id, 'illustration', pages[2].id)
    const image = h.asset(book.id, 'illustration')
    const deletedImage = h.asset(book.id, 'illustration')
    h.tasks.markSuccess(good.taskId, { images: [{ id: image }] })
    h.tasks.markSuccess(bad.taskId, { images: [{ id: 'missing' }] })
    h.tasks.markSuccess(deleted.taskId, { images: [{ id: deletedImage }] })
    h.db.prepare('UPDATE assets SET deleted_at = ? WHERE id = ?').run('deleted', deletedImage)
    h.db.close()
    const reopened = open(h.path)
    reopened.repo.reconcilePendingTasks()
    expect(reopened.repo.getPage(book.id, pages[0].id)).toMatchObject({ imageAssetId: image, imageStatus: 'success' })
    expect(reopened.repo.getPage(book.id, pages[1].id).imageStatus).toBe('failed')
    expect(reopened.repo.getPage(book.id, pages[2].id).imageStatus).toBe('failed')
    reopened.db.prepare('DELETE FROM assets WHERE id = ?').run(image)
    reopened.repo.reconcilePendingTasks()
    expect(reopened.repo.getPage(book.id, pages[0].id)).toMatchObject({ imageAssetId: null, imageStatus: 'failed' })
    const snapshot = reopened.repo.getPages(book.id)
    reopened.repo.reconcilePendingTasks()
    expect(reopened.repo.getPages(book.id)).toEqual(snapshot)
    expect(reopened.db.pragma('foreign_key_check')).toEqual([])
  })

  it('invalidates locked references when deleted and cannot confirm or generate against them', () => {
    const h = open()
    const book = h.create()
    const pages = h.planned(book.id)
    const character = h.repo.getCharacter(book.id)
    const pending = h.schedule(book.id, 'plan')
    h.db.prepare('DELETE FROM assets WHERE id = ?').run(character.referenceAssetId)
    h.repo.reconcilePendingTasks()
    expect(h.repo.getCharacter(book.id).lockedAt).toBeNull()
    expect(h.repo.isTaskCurrent(pending)).toBe(false)
    expect(() => h.schedule(book.id, 'illustration', pages[0].id)).toThrow()
  })

  it('never revives a deleted book or binds a late plan/character/page result', () => {
    for (const operation of ['character', 'plan', 'illustration'] as const) {
      const h = open()
      const book = h.create()
      const pages = operation === 'illustration' ? h.planned(book.id) : []
      if (operation === 'plan') h.locked(book.id)
      const link = h.schedule(book.id, operation, pages[0]?.id)
      h.repo.softDelete(book.id, h.revision(book.id))
      h.tasks.markSuccess(link.taskId, operation === 'plan' ? { plan: makePlan() } : { images: [{ id: h.asset(book.id, operation === 'character' ? 'reference' : 'illustration') }] })
      h.repo.reconcilePendingTasks()
      h.repo.reconcilePendingTasks()
      expect(h.repo.getBook(book.id)).toBeNull()
      expect(h.repo.getBook(book.id, true)?.deletedAt).toBeTruthy()
      expect(h.repo.listBooks().total).toBe(0)
      expect(h.repo.isTaskCurrent(link)).toBe(false)
      expect(h.repo.getTaskLink(link.taskId)?.appliedAt).toBeTruthy()
      expect(() => h.schedule(book.id, operation, pages[0]?.id)).toThrow(expect.objectContaining({ status: 404 }))
    }
  })
})
