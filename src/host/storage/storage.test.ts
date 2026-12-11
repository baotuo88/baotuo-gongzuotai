import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { CreationRepository } from './creationRepository'
import { TaskRepository } from './taskRepository'
import { StorybookRepository } from './StorybookRepository'
import { defaultStorybookSettings } from '../../shared/storybook/presets'
import { PaipiangeDatabase } from './database'
import { getSchemaVersion, latestSchemaVersion, migrateDatabase } from './migrations'
import { resolvePrivatePath } from './paths'

const temporaryRoots: string[] = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    if (root.startsWith(tmpdir())) rmSync(root, { recursive: true, force: true })
  }
})

describe('Host SQLite storage', () => {
  it('creates the private directory structure and migrates the complete schema', async () => {
    const storage = await openTemporaryStorage()
    expect(getSchemaVersion(storage.db)).toBe(latestSchemaVersion)
    expect(existsSync(storage.paths.database)).toBe(true)
    expect(existsSync(storage.paths.images)).toBe(true)
    expect(existsSync(storage.paths.uploads)).toBe(true)
    expect(existsSync(storage.paths.backups)).toBe(true)

    const tables = storage.db.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
    `).all().map((row) => (row as { name: string }).name)
    expect(tables).toEqual(expect.arrayContaining([
      'app_settings',
      'assets',
      'creation_revisions',
      'creations',
      'inspirations',
      'publish_items',
      'tasks',
      'templates',
      'usage_records',
    ]))
    storage.close()
  })

  it('persists, searches, updates, versions, soft-deletes and restores creations', async () => {
    const storage = await openTemporaryStorage()
    const repository = new CreationRepository(storage.db)
    const created = repository.create({
      type: 'article',
      title: '匿名春日草稿',
      summary: '用于自动化测试的公开虚构内容',
      bodyMd: '江南春日的虚构品牌故事。',
      params: { style: 'poetic' },
    })

    expect(repository.getById(created.id)).toMatchObject({ title: '匿名春日草稿', status: 'draft' })
    expect(repository.list({ query: '春日' })).toHaveLength(1)
    expect(repository.list({ query: '%' })).toHaveLength(0)

    const updated = repository.update(created.id, { status: 'queued', bodyMd: '第二版虚构草稿。', isFavorite: true })
    expect(updated).toMatchObject({ status: 'queued', bodyMd: '第二版虚构草稿。', isFavorite: true })

    const firstRevision = repository.saveRevision(created.id, created.bodyMd)
    const secondRevision = repository.saveRevision(created.id, updated?.bodyMd ?? '')
    expect([firstRevision.revisionNo, secondRevision.revisionNo]).toEqual([1, 2])
    expect(repository.listRevisions(created.id).map((item) => item.revisionNo)).toEqual([2, 1])

    expect(repository.softDelete(created.id)).toBe(true)
    expect(repository.getById(created.id)).toBeNull()
    expect(repository.getById(created.id, true)?.deletedAt).toBeTruthy()
    expect(repository.restore(created.id)).toBe(true)
    expect(repository.getById(created.id)?.deletedAt).toBeNull()

    // Hard delete physically removes the row and its revision history.
    expect(repository.remove(created.id)).toBe(true)
    expect(repository.getById(created.id, true)).toBeNull()
    expect(repository.listRevisions(created.id)).toHaveLength(0)
    expect(repository.remove(created.id)).toBe(false)
    storage.close()
  })

  it('persists and clears a creation cover asset id', async () => {
    const storage = await openTemporaryStorage()
    const repository = new CreationRepository(storage.db)
    const created = repository.create({
      type: 'article',
      title: '封面测试草稿',
      bodyMd: '用于封面字段验收的虚构内容。',
    })
    expect(created.coverAssetId).toBeNull()

    const withCover = repository.update(created.id, { coverAssetId: 'asset-123' })
    expect(withCover?.coverAssetId).toBe('asset-123')
    expect(repository.getById(created.id)?.coverAssetId).toBe('asset-123')

    const cleared = repository.update(created.id, { coverAssetId: null })
    expect(cleared?.coverAssetId).toBeNull()
    expect(repository.getById(created.id)?.coverAssetId).toBeNull()
    storage.close()
  })

  it('never creates a video generation record', async () => {
    const storage = await openTemporaryStorage()
    const repository = new CreationRepository(storage.db)
    expect(() => repository.create({ type: 'video-placeholder' as never, title: '不可保存的视频任务' })).toThrow('Unsupported creation type')
    expect(repository.list({ includeDeleted: true })).toHaveLength(0)
    storage.close()
  })

  it('creates a consistent SQLite backup without exposing it outside the backup root', async () => {
    const storage = await openTemporaryStorage()
    const repository = new CreationRepository(storage.db)
    repository.create({ type: 'article', title: '备份验收草稿' })

    const backup = await storage.createBackup()
    expect(existsSync(backup.path)).toBe(true)
    expect(backup.path.startsWith(storage.paths.backups)).toBe(true)

    const backupDb = new Database(backup.path, { readonly: true })
    const count = backupDb.prepare('SELECT COUNT(*) AS count FROM creations').get() as { count: number }
    expect(count.count).toBe(1)
    backupDb.close()
    storage.close()
  })

  it('encrypts new snapshots, restores them, and keeps the safety snapshot encrypted', async () => {
    const key = Buffer.alloc(32, 73)
    const storage = await openTemporaryStorage(key)
    const repository = new CreationRepository(storage.db)
    repository.create({ type: 'article', title: '加密备份中的草稿' })
    const backup = await storage.createBackup()
    expect(backup.filename.endsWith('.sqlite.enc')).toBe(true)

    repository.create({ type: 'article', title: '备份后新增草稿' })
    const result = await storage.restoreBackup(backup.filename)
    expect(result.preRestore.endsWith('.sqlite.enc')).toBe(true)
    const reopened = new Database(storage.paths.database, { readonly: true })
    expect((reopened.prepare('SELECT COUNT(*) AS count FROM creations').get() as { count: number }).count).toBe(1)
    reopened.close()
  })

  it('refuses to restore a damaged encrypted backup without closing the active database', async () => {
    const key = Buffer.alloc(32, 81)
    const storage = await openTemporaryStorage(key)
    const repository = new CreationRepository(storage.db)
    repository.create({ type: 'article', title: '当前数据保留' })
    const backup = await storage.createBackup()
    const damaged = readFileSync(backup.path)
    damaged[25] ^= 0xff
    writeFileSync(backup.path, damaged)

    await expect(storage.restoreBackup(backup.filename)).rejects.toThrow('解密或完整性校验失败')
    expect(storage.db.open).toBe(true)
    expect(repository.list({ includeDeleted: true }).map((row) => row.title)).toContain('当前数据保留')
    storage.close()
  })

  it('restores a backup over the live database and keeps a pre-restore snapshot', async () => {
    const storage = await openTemporaryStorage()
    const repository = new CreationRepository(storage.db)

    // 备份时的状态：1 条数据
    repository.create({ type: 'article', title: '恢复前数据' })
    const backup = await storage.createBackup()

    // 备份后新增一条，恢复后应消失
    repository.create({ type: 'article', title: '备份后新增的数据' })
    expect(repository.list({ includeDeleted: true })).toHaveLength(2)

    let closedAuxiliaryConnection = false
    const result = await storage.restoreBackup(backup.filename, () => { closedAuxiliaryConnection = true })
    expect(closedAuxiliaryConnection).toBe(true)
    expect(result.restartRequired).toBe(true)
    expect(result.filename).toBe(backup.filename)
    expect(result.preRestore).toContain('pre-restore-')
    expect(existsSync(join(storage.paths.backups, result.preRestore))).toBe(true)

    // 恢复后重开数据库，应只有备份时的 1 条
    const reopened = new Database(storage.paths.database, { readonly: true })
    const count = reopened.prepare('SELECT COUNT(*) AS count FROM creations').get() as { count: number }
    expect(count.count).toBe(1)
    reopened.close()
  })

  it('includes private storybook metadata in local snapshots and pauses restored paid work', async () => {
    const storage = await openTemporaryStorage()
    const book = new StorybookRepository(storage.db).createBook(defaultStorybookSettings)
    const tasks = new TaskRepository(storage.db)
    const storybook = tasks.enqueue({ kind: 'image', input: { origin: { kind: 'storybook', id: book.id } }, queuePayload: { mode: 'storybook-image' } })
    const ordinary = tasks.enqueue({ kind: 'text', queuePayload: { topic: '虚构故事' } })
    const backup = await storage.createBackup()
    await storage.restoreBackup(backup.filename)
    const reopened = await PaipiangeDatabase.open({ dataRoot: dirname(storage.paths.root) })
    try {
      expect(new StorybookRepository(reopened.db).getBook(book.id)?.settings.protagonistName).toBe('小星')
      const restoredTasks = new TaskRepository(reopened.db)
      expect(restoredTasks.getById(storybook.id)).toMatchObject({ status: 'paused', errorCode: 'backup_restored' })
      expect(restoredTasks.getById(ordinary.id)?.status).toBe('queued')
    } finally { reopened.close() }
  })

  it('rejects an invalid or missing backup filename for restore', async () => {
    const storage = await openTemporaryStorage()
    await expect(storage.restoreBackup('../evil.sqlite')).rejects.toThrow('无效的备份文件名')
    await expect(storage.restoreBackup('nope.sqlite')).rejects.toThrow('备份不存在')
    storage.close()
  })

  it('rejects absolute paths and traversal outside the private data root', () => {
    const root = join(tmpdir(), 'paipiange-path-test')
    expect(() => resolvePrivatePath(root, '../outside.txt')).toThrow()
    expect(() => resolvePrivatePath(root, 'nested/../../outside.txt')).toThrow()
    expect(() => resolvePrivatePath(root, 'C:\\private.txt')).toThrow()
    expect(resolvePrivatePath(root, 'media/example.txt')).toBe(join(root, 'media', 'example.txt'))
  })

  it('upgrades a v0.3.13 database (user_version=9 with comic tables, no storybooks) cleanly to latest', async () => {
    // Build a v13 DB first, then drop storybook tables + assets private columns and rewind to v9
    // to faithfully mirror a live v0.3.13 database with existing templates, assets, and comic projects.
    const storage = await openTemporaryStorage()
    const dbPath = storage.paths.database
    try {
      storage.db.prepare(
        `INSERT INTO assets (id, kind, name, mime_type, relative_path, size_bytes, width, height, tags_json, created_at)
         VALUES ('asset-keep', 'image', 'comic-cover.png', 'image/png', 'media/images/keep.png', 4, 1, 1, '["comic"]', '2026-12-09T00:00:00Z')`,
      ).run()
      storage.db.prepare(
        `INSERT INTO templates (id, category, name, description, cover_asset_id, prompt_template, fields_json, is_builtin, created_at, updated_at)
         VALUES ('tpl-keep', '通用', '保留模板', 'desc', NULL, 'prompt', '[]', 0, '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z')`,
      ).run()
      storage.db.prepare(
        `INSERT INTO comic_projects (id, title, status, created_at, updated_at)
         VALUES ('comic-keep', '保留漫画', 'draft', '2026-12-09T00:00:00Z', '2026-12-09T00:00:00Z')`,
      ).run()
    } finally {
      storage.close()
    }

    const raw = new Database(dbPath)
    try {
      raw.pragma('foreign_keys = OFF')
      for (const table of [
        'storybook_reader_state',
        'storybook_page_audio',
        'storybook_page_translations',
        'storybook_exports',
        'storybook_page_revisions',
        'storybook_task_links',
        'storybook_pages',
        'storybook_characters',
        'storybooks',
      ]) {
        raw.exec(`DROP TABLE IF EXISTS ${table}`)
      }
      raw.exec(`
        CREATE TABLE assets_v0313 (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK(kind IN ('image','file','prompt','document')),
          name TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          relative_path TEXT NOT NULL,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          width INTEGER,
          height INTEGER,
          tags_json TEXT NOT NULL DEFAULT '[]',
          source_creation_id TEXT REFERENCES creations(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL,
          deleted_at TEXT
        );
        INSERT INTO assets_v0313 (id, kind, name, mime_type, relative_path, size_bytes, width, height, tags_json, source_creation_id, created_at, deleted_at)
          SELECT id, kind, name, mime_type, relative_path, size_bytes, width, height, tags_json, source_creation_id, created_at, deleted_at FROM assets;
        DROP TABLE assets;
        ALTER TABLE assets_v0313 RENAME TO assets;
        CREATE INDEX idx_assets_created ON assets(deleted_at, created_at DESC);
        PRAGMA user_version = 9;
      `)
      raw.pragma('foreign_keys = ON')

      migrateDatabase(raw)

      expect(getSchemaVersion(raw)).toBe(latestSchemaVersion)
      expect(raw.pragma('foreign_key_check')).toEqual([])
      expect(raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'storybooks'").get()).toBeTruthy()
      expect(raw.prepare("SELECT title FROM comic_projects WHERE id = 'comic-keep'").get()).toEqual({ title: '保留漫画' })
      expect(raw.prepare("SELECT name FROM templates WHERE id = 'tpl-keep'").get()).toEqual({ name: '保留模板' })
      expect(raw.prepare("SELECT id FROM assets WHERE id = 'asset-keep'").get()).toEqual({ id: 'asset-keep' })
    } finally {
      raw.close()
    }
  })
})

async function openTemporaryStorage(backupKey?: Buffer) {
  const root = join(tmpdir(), `paipiange-test-${crypto.randomUUID()}`)
  temporaryRoots.push(root)
  return PaipiangeDatabase.open({ dataRoot: root, backupKey })
}
