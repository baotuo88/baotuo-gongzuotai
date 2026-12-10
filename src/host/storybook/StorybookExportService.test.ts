import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultStorybookSettings } from '../../shared/storybook/presets'
import type { StoryPlan } from '../../shared/storybook/types'
import { PaipiangeDatabase } from '../storage/database'
import { AssetRepository } from '../storage/assetRepository'
import { ExportService } from '../storage/exportService'
import { SettingsRepository } from '../storage/SettingsRepository'
import { StorybookRepository } from '../storage/StorybookRepository'
import { TaskRepository } from '../storage/taskRepository'
import { GenerationQueue } from '../queue/GenerationQueue'
import { StorybookService } from './StorybookService'
import { findPdfBrowser, HeadlessChromiumPdfEngine, type StorybookPdfEngine } from './StorybookExportService'

// Valid 1x1 PNG (synthetic test fixture).
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const dirs: string[] = []
const dbs: PaipiangeDatabase[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function makePlan(storyPages = 12): StoryPlan {
  return {
    schemaVersion: 1,
    title: '小星的魔法森林',
    summary: '虚构主角小星在森林里帮助迷路的小兔子找到回家的路。',
    storyBible: {
      style: 'warm watercolor',
      palette: ['warm gold', 'forest green', 'cream'],
      characters: [{ id: 'hero', name: '小星', appearance: '棕色短发、黄色小外套、蓝色长裤' }],
      continuityRules: ['主角发型和外套颜色保持一致'],
    },
    cover: {
      pageNo: 0,
      title: '小星的魔法森林',
      text: '一本属于小星的原创童话书',
      visualBrief: '森林入口的温暖阳光与小星',
      characterIds: ['hero'],
      scene: 'forest-entrance',
      composition: 'wide',
    },
    pages: Array.from({ length: storyPages }, (_, i) => ({
      pageNo: i + 1,
      title: `第 ${i + 1} 站 · 林间微光`,
      text: `第 ${i + 1} 页，小星沿着温暖的森林小路向前走，和小兔子一起发现了发光的花朵。`,
      visualBrief: `森林第 ${i + 1} 处场景`,
      characterIds: ['hero'],
      scene: `forest-${i + 1}`,
      composition: 'medium',
    })),
  }
}

async function setupBook(
  storyPages = 12,
  fillImages = true,
  pdfEngine?: StorybookPdfEngine,
  openLocalPath?: (absolutePath: string, target: 'file' | 'folder') => void,
) {
  const root = mkdtempSync(join(tmpdir(), 'paipiange-sb-p1-'))
  dirs.push(root)
  const storage = await PaipiangeDatabase.open({ dataRoot: root, seedBuiltin: false })
  dbs.push(storage)
  const books = new StorybookRepository(storage.db)
  const assets = new AssetRepository(storage.db, storage.paths)
  const exports = new ExportService(storage.paths)
  const tasks = new TaskRepository(storage.db)
  const settings = new SettingsRepository(storage.db)
  const queue = new GenerationQueue(tasks, { concurrency: 2 })
  const service = new StorybookService({
    db: storage.db, books, tasks, queue, assets, settings,
    exports, paths: storage.paths, pdfEngine, openLocalPath,
  })

  const book = books.createBook({ ...defaultStorybookSettings, requestedPages: storyPages })
  const sourceAsset = assets.save({
    kind: 'image', name: 'private-source-photo.png', mimeType: 'image/png',
    data: TINY_PNG, privateBookId: book.id, privatePurpose: 'source',
  })
  const refAsset = assets.save({
    kind: 'image', name: 'private-char-ref.png', mimeType: 'image/png',
    data: TINY_PNG, privateBookId: book.id, privatePurpose: 'reference',
  })
  books.saveCharacter(book.id, book.revision, { sourceAssetId: sourceAsset.id, referenceAssetId: refAsset.id })
  const locked = books.lockCharacter(book.id, books.getBook(book.id)!.revision, refAsset.id)

  // Save a valid plan via task link
  const planTaskId = books.transaction(() => {
    const target = books.reserveTarget(locked.id, 'plan')
    const task = tasks.start({ kind: 'text' })
    books.linkTask({ ...target, taskId: task.id, bookId: locked.id, operation: 'plan', pageId: null })
    return task.id
  })
  tasks.markSuccess(planTaskId, { plan: makePlan(storyPages) })
  expect(books.applyTaskResultIfCurrent(planTaskId)).toBe(true)
  const afterPlan = books.getBook(book.id)!
  books.confirmPlan(book.id, afterPlan.revision, afterPlan.planRevision)

  const pages = books.getPages(book.id)
  if (fillImages) {
    for (const page of pages) {
      const img = assets.save({
        kind: 'image', name: `page-${page.pageNo}.png`, mimeType: 'image/png',
        data: TINY_PNG, privateBookId: book.id, privatePurpose: 'illustration',
      })
      const imgTaskId = books.transaction(() => {
        const target = books.reserveTarget(book.id, 'illustration', page.id)
        const task = tasks.start({ kind: 'image' })
        books.linkTask({ ...target, taskId: task.id, bookId: book.id, operation: 'illustration', pageId: page.id })
        return task.id
      })
      tasks.markSuccess(imgTaskId, { images: [{ id: img.id }] })
      expect(books.applyTaskResultIfCurrent(imgTaskId)).toBe(true)
    }
  }

  return { storage, books, assets, tasks, service, bookId: book.id, sourceAsset, refAsset }
}

describe('P1 editing, page management, isolation and purge', () => {
  it('supports text editing without invalidating illustrations, keeps revision snapshots and restores cleanly', async () => {
    const { books, service, bookId } = await setupBook(8, true)
    const p1 = books.getPages(bookId).find((p) => p.pageNo === 1)!
    const origImg = p1.imageAssetId!
    const origText = p1.text

    // Text-only edit preserves illustration status = success
    const b1 = service.updatePage(bookId, p1.id, books.getBook(bookId)!.revision, { text: '小星在森林里听见了清脆的鸟鸣声。' })
    const afterTextEdit = books.getPage(bookId, p1.id)
    expect(afterTextEdit.imageStatus).toBe('success')
    expect(afterTextEdit.imageAssetId).toBe(origImg)
    expect(afterTextEdit.textRevision).toBe(p1.textRevision + 1)

    // Visual edit marks illustration stale while preserving previous image
    const b2 = service.updatePage(bookId, p1.id, b1.revision, { prompt: '清晨薄雾中的金色林间小路与小星' })
    expect(books.getPage(bookId, p1.id).imageStatus).toBe('stale')

    // List revisions & restore revision 1
    const revList = service.listPageRevisions(bookId, p1.id)
    expect(revList.revisions.length).toBe(2)
    expect(revList.totalImageBytes).toBeGreaterThan(0)

    service.restorePageRevision(bookId, p1.id, 1, b2.revision)
    const restored = books.getPage(bookId, p1.id)
    expect(restored.text).toBe(origText)
    expect(restored.imageAssetId).toBe(origImg)
    expect(restored.imageStatus).toBe('success')
  })

  it('reorders, inserts and deletes story pages while keeping cover fixed at 0 and contiguous numbering', async () => {
    const { books, service, bookId } = await setupBook(8, false)
    const initial = books.getPages(bookId)
    const story = initial.filter((p) => p.pageType === 'story')

    // Reverse story pages
    const reversedIds = [...story].reverse().map((p) => p.id)
    const afterReorder = service.reorderPages(bookId, reversedIds, books.getBook(bookId)!.revision)
    const reordered = books.getPages(bookId)
    expect(reordered[0].pageNo).toBe(0)
    expect(reordered[0].pageType).toBe('cover')
    expect(reordered[1].id).toBe(story[story.length - 1].id)
    expect(reordered.map((p) => p.pageNo)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])

    // Insert a page after page 1
    const inserted = service.insertPage(bookId, afterReorder.revision, {
      afterPageId: reordered[1].id,
      title: '隐藏树屋',
      text: '小星在老橡树上发现了一座温暖的小木屋。',
    })
    expect(inserted.page.pageNo).toBe(2)
    expect(books.getPages(bookId).map((p) => p.pageNo)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])

    // Cover cannot be deleted
    expect(() => service.deletePage(bookId, reordered[0].id, inserted.book.revision)).toThrow(/封面/)

    // Delete inserted page -> contiguous 0..8 restored
    service.deletePage(bookId, inserted.page.id, inserted.book.revision)
    expect(books.getPages(bookId).map((p) => p.pageNo)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
  })

  it('duplicates independently without copying original photos, isolates parallel edits, and purges cleanly without leaking assets', async () => {
    const { books, assets, service, bookId, sourceAsset } = await setupBook(8, true)
    const copy = service.duplicate(bookId)
    expect(copy.id).not.toBe(bookId)
    expect(books.getCharacter(copy.id).sourceAssetId).toBeNull()
    expect(books.getCharacter(copy.id).referenceAssetId).not.toBeNull()
    expect(books.getCharacter(copy.id).referenceAssetId).not.toBe(books.getCharacter(bookId).referenceAssetId)

    // Parallel edit isolation
    const pageA = books.getPages(bookId)[1]
    const pageB = books.getPages(copy.id)[1]
    service.updatePage(bookId, pageA.id, books.getBook(bookId)!.revision, { text: '这是第一本书独有的修改。' })
    expect(books.getPage(copy.id, pageB.id).text).not.toContain('第一本书独有')

    // Soft-delete -> hidden from normal list, visible in trash -> restore -> purge
    service.delete(bookId, books.getBook(bookId)!.revision)
    expect(service.list(20, 0, '', 'updated_desc', false).items.some((i) => i.id === bookId)).toBe(false)
    expect(service.list(20, 0, '', 'updated_desc', true).items.some((i) => i.id === bookId)).toBe(true)

    service.restore(bookId)
    expect(service.list(20, 0, '', 'updated_desc', false).items.some((i) => i.id === bookId)).toBe(true)

    const sourcePath = assets.resolveAbsolutePath(sourceAsset)
    expect(existsSync(sourcePath)).toBe(true)

    const purged = service.purge(bookId, bookId)
    expect(purged.ok).toBe(true)
    expect(purged.deletedAssets).toBeGreaterThan(0)
    expect(existsSync(sourcePath)).toBe(false)
    expect(assets.getById(sourceAsset.id)).toBeNull()

    // Duplicate book's assets remain intact after purging original book
    const copyDetail = service.detail(copy.id)
    expect(copyDetail.progress.success).toBe(9)
    expect(assets.list()).toHaveLength(0) // private assets never leak into general asset library
  })
})

describe('P1 real PDF / HTML / Markdown / ZIP export', () => {
  const fakePdfEngine: StorybookPdfEngine = {
    async renderHtmlToPdf({ html }) {
      return Buffer.from(`%PDF-1.4\n% synthetic length=${html.length}\n%%EOF`, 'utf8')
    },
    async renderHtmlToPageImages({ html }) {
      const count = (html.match(/class="sb-page\b/g) ?? []).length
      return Array.from({ length: count }, () => Buffer.from(TINY_PNG))
    },
  }

  it('exports safe offline HTML, Markdown and ZIP (full + images-only) with draft guard and zero private leakage', async () => {
    const { service, bookId, sourceAsset, refAsset } = await setupBook(8, false, fakePdfEngine)

    // Full ZIP blocked when pages are missing unless allowDraft=true
    await expect(service.exportBook(bookId, { format: 'zip', variant: 'full' })).rejects.toThrow(/缺少插画/)

    // Allow draft full ZIP succeeds and records missingPages in manifest
    const draftZip = await service.exportBook(bookId, { format: 'zip', variant: 'full', allowDraft: true })
    expect(draftZip.status).toBe('success')
    expect(draftZip.missingPages).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])

    // Standalone HTML & Markdown never contain source photo ID, reference sheet ID, or unescaped tags
    const htmlRec = await service.exportBook(bookId, { format: 'html' })
    const htmlContent = service.downloadExport(htmlRec.id).data.toString('utf8')
    expect(htmlContent).toContain('小星的魔法森林')
    expect(htmlContent).not.toContain(sourceAsset.id)
    expect(htmlContent).not.toContain(refAsset.id)
    expect(htmlContent).not.toMatch(/https?:\/\//i)

    const mdRec = await service.exportBook(bookId, { format: 'markdown' })
    const mdContent = service.downloadExport(mdRec.id).data.toString('utf8')
    expect(mdContent).toContain('# 小星的魔法森林')
    expect(mdContent).toContain('## 封面')
    expect(mdContent).not.toContain(sourceAsset.id)

    // Rendered-images ZIP enforces draft guard and packages pages/*.png + manifest.json
    await expect(service.exportBook(bookId, { format: 'zip', variant: 'rendered-images' })).rejects.toThrow(/缺少插画/)
    const renderedDraftZip = await service.exportBook(bookId, { format: 'zip', variant: 'rendered-images', allowDraft: true })
    expect(renderedDraftZip.status).toBe('success')
    expect(renderedDraftZip.variant).toBe('rendered-images')
    expect(renderedDraftZip.fileName).toMatch(/-pages\.zip$/)
    const renderedRaw = service.downloadExport(renderedDraftZip.id).data.toString('latin1')
    expect(renderedRaw).toContain('manifest.json')
    expect(renderedRaw).toContain('pages/000-cover.png')
    expect(renderedRaw).toContain('pages/008.png')
    expect(renderedRaw).not.toContain(sourceAsset.id)
    expect(renderedRaw).not.toContain(refAsset.id)
  })

  it('renders a real 13-page Chinese PDF via headless Edge/Chrome CDP (cover + 12 story pages)', async () => {
    const browser = findPdfBrowser()
    if (!browser) return
    const { service, bookId, sourceAsset, refAsset } = await setupBook(12, true, new HeadlessChromiumPdfEngine())

    const pdfRec = await service.exportBook(bookId, { format: 'pdf', layout: 'portrait-4x5' })
    expect(pdfRec.status).toBe('success')
    expect(pdfRec.sizeBytes).toBeGreaterThan(10_000)

    const { data, mimeType } = service.downloadExport(pdfRec.id)
    expect(mimeType).toBe('application/pdf')
    expect(data.subarray(0, 5).toString('ascii')).toBe('%PDF-')

    // Verify PDF page tree reports exactly 13 physical pages (cover + 12 story pages).
    const rawLatin = data.toString('latin1')
    const pageMatches = rawLatin.match(/\/Type\s*\/Page\b(?!s)/g) ?? []
    expect(pageMatches.length).toBe(13)

    // Full ZIP with all 13 images + real book.pdf + index.html + story.md + manifest.json
    const zipRec = await service.exportBook(bookId, { format: 'zip', variant: 'full', layout: 'portrait-4x5' })
    expect(zipRec.status).toBe('success')
    expect(zipRec.missingPages).toEqual([])
    const zipRaw = service.downloadExport(zipRec.id).data.toString('latin1')
    expect(zipRaw).toContain('book.pdf')
    expect(zipRaw).toContain('index.html')
    expect(zipRaw).toContain('story.md')
    expect(zipRaw).toContain('manifest.json')
    expect(zipRaw).toContain('images/000-cover.png')
    expect(zipRaw).toContain('images/012.png')
    expect(zipRaw).not.toContain(sourceAsset.id)
    expect(zipRaw).not.toContain(refAsset.id)
  }, 45_000)

  it('renders real high-DPI Chinese PNG page images with text via headless Edge/Chrome CDP', async () => {
    const browser = findPdfBrowser()
    if (!browser) return
    const engine = new HeadlessChromiumPdfEngine()
    const { service, bookId, sourceAsset, refAsset } = await setupBook(4, true, engine)

    const pagesZipRec = await service.exportBook(bookId, {
      format: 'zip',
      variant: 'rendered-images',
      layout: 'portrait-4x5',
    })
    expect(pagesZipRec.status).toBe('success')
    expect(pagesZipRec.variant).toBe('rendered-images')
    expect(pagesZipRec.fileName).toMatch(/-pages\.zip$/)
    expect(pagesZipRec.missingPages).toEqual([])
    expect(pagesZipRec.sizeBytes).toBeGreaterThan(20_000)

    const { data, mimeType } = service.downloadExport(pagesZipRec.id)
    expect(mimeType).toBe('application/zip')
    const zipRaw = data.toString('latin1')
    expect(zipRaw).toContain('manifest.json')
    expect(zipRaw).toContain('pages/000-cover.png')
    expect(zipRaw).toContain('pages/001.png')
    expect(zipRaw).toContain('pages/002.png')
    expect(zipRaw).toContain('pages/003.png')
    expect(zipRaw).toContain('pages/004.png')
    expect(zipRaw).not.toContain(sourceAsset.id)
    expect(zipRaw).not.toContain(refAsset.id)

    // Also verify direct page image dimensions from PNG IHDR (2x 4:5 portrait ~1210x1512)
    const rendered = await engine.renderHtmlToPageImages({
      html: `<!doctype html><html><body style="margin:0"><section class="sb-page" style="width:160mm;height:200mm;background:#faf5ec;">测试中文标题</section></body></html>`,
      widthMm: 160,
      heightMm: 200,
    })
    expect(rendered).toHaveLength(1)
    const png = rendered[0]
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    const width = png.readUInt32BE(16)
    const height = png.readUInt32BE(20)
    expect(width).toBeGreaterThanOrEqual(1200)
    expect(height).toBeGreaterThanOrEqual(1500)
  }, 45_000)

  it('opens exported local file and containing folder safely while rejecting missing exports', async () => {
    const opened: Array<{ path: string; target: 'file' | 'folder' }> = []
    const { service, storage, bookId } = await setupBook(4, false, fakePdfEngine, (path, target) => {
      opened.push({ path, target })
    })
    const mdRec = await service.exportBook(bookId, { format: 'markdown' })

    const fileRes = service.openExport(mdRec.id, 'file')
    expect(fileRes).toEqual({ ok: true, target: 'file', fileName: mdRec.fileName })
    const folderRes = service.openExport(mdRec.id, 'folder')
    expect(folderRes).toEqual({ ok: true, target: 'folder', fileName: mdRec.fileName })

    expect(opened).toHaveLength(2)
    expect(opened[0].target).toBe('file')
    expect(opened[1].target).toBe('folder')
    expect(opened[0].path).toBe(opened[1].path)
    expect(existsSync(opened[0].path)).toBe(true)
    expect(opened[0].path.startsWith(storage.paths.root)).toBe(true)

    expect(() => service.openExport('non-existent-id', 'file')).toThrow(/导出记录不存在/)
    rmSync(opened[0].path, { force: true })
    expect(() => service.openExport(mdRec.id, 'folder')).toThrow(/导出文件已丢失/)
  })
})
