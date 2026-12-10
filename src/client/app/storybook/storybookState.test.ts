import { describe, expect, it } from 'vitest'
import { defaultStorybookSettings } from '../../../shared/storybook/presets'
import type { StorybookDetail, StorybookPageRecord } from '../../../shared/storybook/types'
import type { Backend } from '../hostClient'
import { HostError } from '../hostClient/client'
import { activeTask, deriveWizardStep, estimateImages, generationBlock, resolveDefaultModels, saveLastModelPicks, selectedPage, settingsEqual, storybookError, validateUploadMeta } from './storybookState'
import { stepLightboxIndex } from './StorybookLightbox'

// Synthetic unit-test records only; no generated content or real personal data.
function fixture(): StorybookDetail {
  return {
    book: { id: 'book-a', title: '', settings: { ...defaultStorybookSettings, textBackendId: 'text-test', textModel: 'test', imageBackendId: 'image-test', imageModel: 'test' }, consent: { guardian: true, text: true, image: true, photo: false, textConfigKey: 'test', imageConfigKey: 'test' }, storyBible: null, revision: 1, planRevision: 1, desiredPlanVersion: 1, confirmedPlanRevision: 1, createdAt: '', updatedAt: '', deletedAt: null },
    character: { id: 'character-a', bookId: 'book-a', description: '', sourceAssetId: null, referenceAssetId: 'reference-a', referenceVersion: 1, desiredVersion: 1, lockedAt: 'test' },
    pages: [], tasks: [], progress: { total: 0, success: 0, failed: 0, active: 0, stale: 0 }, imageCapability: { supported: true, verified: true, reason: '' }, derivedStatus: 'editing',
  }
}
function page(bookId: string, id: string, pageNo: number): StorybookPageRecord {
  return { id, bookId, pageNo, pageType: pageNo === 0 ? 'cover' : 'story', title: '', text: '', visualBrief: '', characterIds: [], scene: '', composition: '', prompt: '', imageAssetId: null, imageRevision: 0, textRevision: 1, desiredImageVersion: 1, generatedCharacterVersion: null, imageStatus: 'idle', lastError: null }
}

describe('storybook client state', () => {
  it('requires character confirmation even in explicit text-only mode', () => {
    const detail = fixture()
    detail.book.settings.consistency = 'text-only'
    detail.character.lockedAt = null
    expect(generationBlock(detail, 'plan')).toContain('锁定角色')
    expect(generationBlock(detail, 'illustration')).toContain('锁定角色')
  })
  it('never silently falls back when reference capability is unverified', () => {
    const detail = fixture()
    detail.imageCapability.verified = false
    expect(generationBlock(detail, 'illustration')).toContain('尚未验证')
    detail.book.settings.consistency = 'text-only'
    expect(generationBlock(detail, 'illustration')).toBeNull()
  })
  it('requires current plan approval, not approval of a previous revision', () => {
    const detail = fixture()
    detail.book.planRevision = 2
    expect(generationBlock(detail, 'illustration')).toContain('确认当前分镜')
  })
  it('requires photo consent only when an original photo is sent', () => {
    const detail = fixture()
    detail.character.lockedAt = null
    expect(generationBlock(detail, 'character')).toBeNull()
    detail.character.sourceAssetId = 'photo-test'
    expect(generationBlock(detail, 'character')).toContain('原照外传')
    detail.book.consent!.photo = true
    expect(generationBlock(detail, 'character')).toBeNull()
  })
  it('allows actual verification with an unlocked reference, not with a locked one', () => {
    const detail = fixture()
    expect(generationBlock(detail, 'verify')).toContain('未锁定')
    detail.character.lockedAt = null
    expect(generationBlock(detail, 'verify')).toBeNull()
    detail.character.referenceAssetId = null
    expect(generationBlock(detail, 'verify')).toContain('角色图')
  })
  it('blocks missing models, consent and active work with actionable reasons', () => {
    const detail = fixture()
    detail.book.consent = null
    expect(generationBlock(detail, 'plan')).toContain('合法授权')
    const withoutModel = fixture()
    withoutModel.book.settings.textBackendId = ''
    expect(generationBlock(withoutModel, 'plan')).toContain('文字模型')
    const active = fixture()
    active.tasks = [{ id: 'test-task', operation: 'plan', pageId: null, status: 'paused', attempt: 1, retryCount: 0, errorMessage: null, createdAt: '' }]
    expect(generationBlock(active, 'plan')).toContain('当前任务')
    expect(activeTask('paused')).toBe(true)
    expect(activeTask('failed')).toBe(false)
  })
  it('resumes the requested page only within its own book and falls back to cover', () => {
    const detail = fixture()
    detail.pages = [page('book-a', 'page-a', 1), page('book-b', 'page-b', 0), page('book-a', 'cover-a', 0)]
    expect(selectedPage(detail, 'page-a')?.id).toBe('page-a')
    expect(selectedPage(detail, 'page-b')?.id).toBe('cover-a')
    expect(selectedPage(detail, 'old-page')?.id).toBe('cover-a')
  })
  it('estimates only from user prices; missing price never means free', () => {
    expect(estimateImages(13, null)).toBe('13 张 · 价格未知')
    expect(estimateImages(13, 0.2)).toContain('¥2.60')
    expect(estimateImages(1, NaN)).toContain('价格未知')
    expect(estimateImages(1, 0)).toContain('¥0.00')
  })
  it('detects model and custom theme edits without relying on key order', () => {
    expect(settingsEqual(defaultStorybookSettings, { ...defaultStorybookSettings })).toBe(true)
    expect(settingsEqual(defaultStorybookSettings, { ...defaultStorybookSettings, imageModel: 'changed' })).toBe(false)
    expect(settingsEqual(defaultStorybookSettings, { ...defaultStorybookSettings, customTheme: 'test theme' })).toBe(false)
  })
  it('reports conflicts and disconnection without fabricating success', () => {
    expect(storybookError(new HostError('revision', 409))).toContain('未保存编辑仍保留')
    expect(storybookError(new HostError('offline', 0))).toContain('不保存到浏览器')
  })
  it('rejects oversized, unsupported and invalid-dimension uploads', () => {
    const valid = { type: 'image/png', size: 1024 }
    expect(() => validateUploadMeta(valid, 4096, 4096)).not.toThrow()
    expect(() => validateUploadMeta({ ...valid, type: 'image/svg+xml' }, 10, 10)).toThrow('PNG')
    expect(() => validateUploadMeta({ ...valid, size: 10 * 1024 * 1024 + 1 }, 10, 10)).toThrow('10MB')
    expect(() => validateUploadMeta(valid, 4097, 10)).toThrow('4096')
    expect(() => validateUploadMeta(valid, 0, 10)).toThrow('无法解码')
  })
  it('derives the 4 wizard steps strictly from character lock, plan approval, and full completion', () => {
    const detail = fixture()
    detail.character.lockedAt = null
    expect(deriveWizardStep(detail)).toBe(1)

    detail.character.lockedAt = '2026-01-01T00:00:00Z'
    detail.pages = []
    expect(deriveWizardStep(detail)).toBe(2)

    detail.pages = [page('book-a', 'cover-a', 0), page('book-a', 'page-1', 1)]
    detail.book.confirmedPlanRevision = 0
    expect(deriveWizardStep(detail)).toBe(2)

    detail.book.confirmedPlanRevision = detail.book.planRevision
    detail.progress = { total: 2, success: 1, failed: 0, active: 0, stale: 0 }
    expect(deriveWizardStep(detail)).toBe(3)

    detail.progress = { total: 2, success: 2, failed: 0, active: 0, stale: 1 }
    expect(deriveWizardStep(detail)).toBe(3)

    detail.progress = { total: 2, success: 2, failed: 0, active: 0, stale: 0 }
    expect(deriveWizardStep(detail)).toBe(4)
  })
  it('auto-fills text and image models: skips keyless direct backends and prefers local ComfyUI', () => {
    const store = new Map<string, string>()
    const original = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v) },
        removeItem: (k: string) => { store.delete(k) },
      },
    })
    try {
      const backends: Backend[] = [
        { id: 'txt-nokey', name: 'NoKey Text', kind: 'llm-text', text: { baseUrl: 'https://example.invalid/v1', hasApiKey: false, model: 'bad-model' }, createdAt: '', updatedAt: '' },
        { id: 'txt-ok', name: 'Good Text', kind: 'llm-text', text: { baseUrl: 'https://example.invalid/v1', hasApiKey: true, model: 'model-t2' }, createdAt: '', updatedAt: '' },
        { id: 'img-1', name: 'Image A', kind: 'llm-image', llm: { baseUrl: 'https://example.invalid/v1', hasApiKey: true, model: 'model-i1', models: ['model-i1'] }, createdAt: '', updatedAt: '' },
        { id: 'comfy-1', name: 'Comfy Local', kind: 'comfyui', comfyui: { server: 'http://127.0.0.1:8188' }, createdAt: '', updatedAt: '' },
      ]
      // Skips keyless direct text backend and prefers local ComfyUI with server fallback matching GroupedModelPicker
      expect(resolveDefaultModels(backends)).toEqual({
        textBackendId: 'txt-ok',
        textModel: 'model-t2',
        imageBackendId: 'comfy-1',
        imageModel: 'http://127.0.0.1:8188',
      })
      // Remembers user-chosen remote image backend once explicitly saved
      saveLastModelPicks({ textBackendId: 'txt-ok', textModel: 'model-t2', imageBackendId: 'img-1', imageModel: 'model-i1' })
      expect(resolveDefaultModels(backends)).toEqual({
        textBackendId: 'txt-ok',
        textModel: 'model-t2',
        imageBackendId: 'img-1',
        imageModel: 'model-i1',
      })
      // Falls back cleanly if a saved backend was removed
      expect(resolveDefaultModels([backends[1], backends[3]])).toEqual({
        textBackendId: 'txt-ok',
        textModel: 'model-t2',
        imageBackendId: 'comfy-1',
        imageModel: 'http://127.0.0.1:8188',
      })
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: original })
    }
  })
  it('wraps lightbox prev/next indices cleanly for keyboard and button navigation', () => {
    expect(stepLightboxIndex(0, -1, 6)).toBe(5)
    expect(stepLightboxIndex(5, 1, 6)).toBe(0)
    expect(stepLightboxIndex(2, 1, 6)).toBe(3)
    expect(stepLightboxIndex(2, -1, 6)).toBe(1)
    expect(stepLightboxIndex(0, 1, 1)).toBe(0)
    expect(stepLightboxIndex(0, 1, 0)).toBe(0)
  })
})
