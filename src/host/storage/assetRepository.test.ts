import { existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AssetRepository, isPrivateAsset } from './assetRepository'
import { CreationRepository } from './creationRepository'
import { PaipiangeDatabase } from './database'

const temporaryRoots: string[] = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    if (root.startsWith(tmpdir())) rmSync(root, { recursive: true, force: true })
  }
})

async function openTemporaryStorage() {
  const root = join(tmpdir(), `paipiange-asset-test-${crypto.randomUUID()}`)
  temporaryRoots.push(root)
  return PaipiangeDatabase.open({ dataRoot: root })
}

function insertSyntheticBook(storage: PaipiangeDatabase) {
  const id = crypto.randomUUID()
  storage.db.prepare(`INSERT INTO storybooks (id, settings_json, created_at, updated_at) VALUES (?, '{}', '', '')`).run(id)
  return id
}

describe('AssetRepository private ownership', () => {
  it('excludes every private purpose from generic lists, usage, duplicates and orphan cleanup', async () => {
    const storage = await openTemporaryStorage()
    try {
      const repo = new AssetRepository(storage.db, storage.paths)
      const creation = new CreationRepository(storage.db).create({ type: 'image', title: 'synthetic' })
      const bookId = insertSyntheticBook(storage)
      const common = { kind: 'image' as const, name: 'synthetic.png', mimeType: 'image/png', data: Buffer.from('synthetic-only'), tags: ['test'] }
      const ordinary = repo.save(common)
      expect(ordinary).toMatchObject({ privateBookId: null, privatePurpose: null })
      expect(isPrivateAsset(ordinary)).toBe(false)
      for (const purpose of ['source', 'reference', 'illustration'] as const) {
        const saved = repo.save({ ...common, sourceCreationId: creation.id, privateBookId: bookId, privatePurpose: purpose })
        expect(repo.getById(saved.id)).toMatchObject({ privateBookId: bookId, privatePurpose: purpose })
        expect(isPrivateAsset(saved)).toBe(true)
        expect(repo.softDelete(saved.id)).toBe(false)
        expect(repo.updateTags(saved.id, ['changed'])).toBe(false)
      }
      expect(repo.list().map((asset) => asset.id)).toEqual([ordinary.id])
      expect(repo.list('image', 100, 0, ['test'], 'synthetic')).toHaveLength(1)
      expect(repo.listByCreation(creation.id)).toEqual([])
      expect(repo.getStorageUsage()).toMatchObject({ activeCount: 1, activeBytes: common.data.length })
      expect(repo.findDuplicateStats()).toEqual({ groupCount: 0, duplicateCount: 0, duplicateBytes: 0 })
      expect(repo.listOrphans()).toEqual({ ids: [ordinary.id], freedBytes: common.data.length })
      storage.db.prepare("UPDATE assets SET deleted_at = 'synthetic-time' WHERE private_book_id IS NOT NULL").run()
      expect(repo.listDeleted()).toEqual([])
      expect(repo.countDeleted()).toEqual({ count: 0, freedBytes: 0 })
      expect(repo.purgeDeleted()).toEqual({ count: 0, freedBytes: 0 })
      const privateIds = storage.db.prepare('SELECT id FROM assets WHERE private_book_id IS NOT NULL').all() as Array<{ id: string }>
      expect(privateIds).toHaveLength(3)
      for (const { id } of privateIds) {
        expect(repo.restore(id)).toBe(false)
        expect(existsSync(repo.resolveAbsolutePath(repo.getById(id)!))).toBe(true)
      }
    } finally { storage.close() }
  })

  it('protects storybook references but retains internal deletion of detached private assets', async () => {
    const storage = await openTemporaryStorage()
    try {
      const repo = new AssetRepository(storage.db, storage.paths)
      const bookId = insertSyntheticBook(storage)
      const saved = repo.save({ kind: 'image', name: 'synthetic.png', mimeType: 'image/png', data: Buffer.from('synthetic'), privateBookId: bookId, privatePurpose: 'reference' })
      storage.db.prepare(`INSERT INTO storybook_characters (id, book_id, reference_asset_id, created_at, updated_at) VALUES (?, ?, ?, '', '')`).run(crypto.randomUUID(), bookId, saved.id)
      expect(repo.hardDelete(saved.id)).toBe(false)
      expect(existsSync(repo.resolveAbsolutePath(saved))).toBe(true)
      storage.db.prepare('UPDATE storybook_characters SET reference_asset_id = NULL WHERE book_id = ?').run(bookId)
      expect(repo.hardDelete(saved.id)).toBe(true)
      expect(existsSync(repo.resolveAbsolutePath(saved))).toBe(false)
    } finally { storage.close() }
  })

  it('does not remove active task inputs or creation covers', async () => {
    const storage = await openTemporaryStorage()
    try {
      const repo = new AssetRepository(storage.db, storage.paths)
      const saved = repo.save({ kind: 'image', name: 'synthetic.png', mimeType: 'image/png', data: Buffer.from('synthetic') })
      const creations = new CreationRepository(storage.db)
      const creation = creations.create({ type: 'image', coverAssetId: saved.id })
      expect(repo.hardDelete(saved.id)).toBe(false)
      creations.update(creation.id, { coverAssetId: null })
      storage.db.prepare(`INSERT INTO tasks (id, kind, status, input_json, created_at) VALUES (?, 'image', 'running', ?, '')`).run(crypto.randomUUID(), JSON.stringify({ referenceAssetId: saved.id }))
      expect(repo.hardDelete(saved.id)).toBe(false)
      expect(repo.getById(saved.id)).not.toBeNull()
    } finally { storage.close() }
  })

  it('protects assets referenced only by persisted queue payloads', async () => {
    const storage = await openTemporaryStorage()
    try {
      const repo = new AssetRepository(storage.db, storage.paths)
      const saved = repo.save({ kind: 'image', name: 'synthetic.png', mimeType: 'image/png', data: Buffer.from('synthetic') })
      const taskId = crypto.randomUUID()
      storage.db.prepare(`INSERT INTO tasks (id, kind, status, queue_payload_json, created_at) VALUES (?, 'image', 'paused', ?, '')`)
        .run(taskId, JSON.stringify({ requests: [{ referenceAssetIds: [saved.id] }] }))
      expect(repo.hardDelete(saved.id)).toBe(false)
      expect(repo.listOrphans().ids).not.toContain(saved.id)
      storage.db.prepare('UPDATE tasks SET queue_payload_json = NULL WHERE id = ?').run(taskId)
      expect(repo.hardDelete(saved.id)).toBe(true)
    } finally { storage.close() }
  })

  it('validates private ownership and cleans a file if metadata insertion fails', async () => {
    const storage = await openTemporaryStorage()
    try {
      const repo = new AssetRepository(storage.db, storage.paths)
      const common = { kind: 'image' as const, name: 'synthetic.png', mimeType: 'image/png', data: Buffer.from('synthetic') }
      expect(() => repo.save({ ...common, privatePurpose: 'source' })).toThrow(/ownership/)
      expect(() => repo.save({ ...common, privateBookId: '' })).toThrow(/ownership/)
      const nullablePurpose = repo.save({ ...common, privateBookId: insertSyntheticBook(storage) })
      expect(isPrivateAsset(nullablePurpose)).toBe(true)
      expect(nullablePurpose.privatePurpose).toBeNull()
      expect(repo.list()).toEqual([])
      const before = readdirSync(storage.paths.images)
      expect(() => repo.save({ ...common, privateBookId: crypto.randomUUID(), privatePurpose: 'source' })).toThrow()
      expect(readdirSync(storage.paths.images)).toEqual(before)
    } finally { storage.close() }
  })
})

describe('AssetRepository disk cleanup', () => {
  it('hardDelete removes the file from disk and the row', async () => {
    const storage = await openTemporaryStorage()
    const repo = new AssetRepository(storage.db, storage.paths)
    const saved = repo.save({ kind: 'image', name: 'x.png', mimeType: 'image/png', data: Buffer.from('png-bytes') })
    const absolute = repo.resolveAbsolutePath(saved)
    expect(existsSync(absolute)).toBe(true)

    expect(repo.hardDelete(saved.id)).toBe(true)
    expect(existsSync(absolute)).toBe(false)
    expect(repo.getById(saved.id)).toBeNull()
    expect(repo.hardDelete(saved.id)).toBe(false)
    storage.close()
  })

  it('purgeDeleted empties the trash and frees bytes', async () => {
    const storage = await openTemporaryStorage()
    const repo = new AssetRepository(storage.db, storage.paths)
    const a = repo.save({ kind: 'image', name: 'a.png', mimeType: 'image/png', data: Buffer.alloc(1000) })
    const b = repo.save({ kind: 'image', name: 'b.png', mimeType: 'image/png', data: Buffer.alloc(2000) })
    repo.softDelete(a.id)
    repo.softDelete(b.id)
    expect(repo.countDeleted()).toEqual({ count: 2, freedBytes: 3000 })

    const result = repo.purgeDeleted()
    expect(result.count).toBe(2)
    expect(result.freedBytes).toBe(3000)
    expect(repo.countDeleted()).toEqual({ count: 0, freedBytes: 0 })
    expect(existsSync(repo.resolveAbsolutePath(a))).toBe(false)
    expect(existsSync(repo.resolveAbsolutePath(b))).toBe(false)
    storage.close()
  })

  it('listOrphans excludes images referenced by a creation cover or a graphic session', async () => {
    const storage = await openTemporaryStorage()
    const repo = new AssetRepository(storage.db, storage.paths)
    const creations = new CreationRepository(storage.db)

    const orphan = repo.save({ kind: 'image', name: 'orphan.png', mimeType: 'image/png', data: Buffer.alloc(10) })
    const covered = repo.save({ kind: 'image', name: 'covered.png', mimeType: 'image/png', data: Buffer.alloc(20) })
    const inSession = repo.save({ kind: 'image', name: 'session.png', mimeType: 'image/png', data: Buffer.alloc(30) })

    creations.create({ type: 'image', title: '带封面', coverAssetId: covered.id })
    storage.db.prepare(`
      INSERT INTO graphic_sessions (id, source_text, topic, page_count, text_pick, image_pick, storyboard_json, pages_json, session_id, updated_at)
      VALUES ('current', '', '', 1, '', '', NULL, ?, '', ?)
    `).run(JSON.stringify([{ page: {}, assetId: inSession.id }]), new Date().toISOString())

    const orphans = repo.listOrphans()
    expect(orphans.ids).toEqual([orphan.id])
    expect(orphans.freedBytes).toBe(10)
    storage.close()
  })

  it('restores deleted assets and reports storage usage plus exact-content duplicates', async () => {
    const storage = await openTemporaryStorage()
    const repo = new AssetRepository(storage.db, storage.paths)
    const bytes = Buffer.from('same-content')
    const a = repo.save({ kind: 'image', name: 'a.png', mimeType: 'image/png', data: bytes })
    repo.save({ kind: 'image', name: 'b.png', mimeType: 'image/png', data: bytes })
    repo.save({ kind: 'file', name: 'notes.txt', mimeType: 'text/plain', data: Buffer.from('notes') })

    expect(repo.getStorageUsage()).toMatchObject({ activeCount: 3, activeBytes: bytes.length * 2 + 5 })
    expect(repo.findDuplicateStats()).toEqual({ groupCount: 1, duplicateCount: 1, duplicateBytes: bytes.length })

    expect(repo.softDelete(a.id)).toBe(true)
    expect(repo.listDeleted().map((asset) => asset.id)).toEqual([a.id])
    expect(repo.restore(a.id)).toBe(true)
    expect(repo.listDeleted()).toEqual([])
    expect(repo.list('image')).toHaveLength(2)
    storage.close()
  })
})
