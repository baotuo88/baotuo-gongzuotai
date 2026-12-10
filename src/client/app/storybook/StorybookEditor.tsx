import {
  ArrowDown, ArrowLeft, ArrowUp, BookOpen, BookOpenText, CaretLeft, CaretRight,
  CheckCircle, ClockCounterClockwise, Export, FloppyDisk, MagnifyingGlassPlus, Plus, Sparkle, SpeakerHigh, Translate, Trash,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { buildSpreadPairs, computePageTypography, resolveLayoutSpec, STORYBOOK_LAYOUTS } from '../../../shared/storybook/layout'
import type {
  StorybookLanguage, StorybookLayoutId, StorybookPageRecord, StorybookPageRevision,
  StorybookSettings, StorybookTtsEngineStatus, StorybookViewMode,
} from '../../../shared/storybook/types'
import type { Backend } from '../hostClient'
import * as api from '../hostClient/storybook'
import { extractImageFilesFromClipboard } from '../pasteImages'
import { formatLocalTime } from '../primitives'
import { StorybookSetup } from './StorybookSetup'
import { StorybookExportDialog } from './StorybookExportDialog'
import { StorybookLightbox, type StorybookLightboxItem } from './StorybookLightbox'
import { StorybookReader } from './StorybookReader'
import {
  activeTask, derivedStatusLabels, deriveWizardStep, estimateImages, generationBlock,
  imageStatusLabels, readStorybookUpload, saveLastModelPicks, selectedPage, settingsEqual, storybookError,
} from './storybookState'
import { useStorybook } from './useStorybook'

function PrivateImage({ bookId, assetId, alt }: { bookId: string; assetId: string; alt: string }) {
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => { setFailed(false) }, [assetId])
  return failed ? (
    <div className="pa-sb-image-error">
      <span>私有图片无法读取，请检查 Host 或素材是否丢失。</span>
      <button type="button" className="pa-secondary-button" onClick={() => { setFailed(false); setRetry(n => n + 1) }}>重新读取</button>
    </div>
  ) : (
    <img src={`${api.storybookAssetUrl(bookId, assetId)}&retry=${retry}`} alt={alt} loading="lazy" onError={() => setFailed(true)} />
  )
}

type ConsentDraft = { guardian: boolean; text: boolean; image: boolean; photo: boolean }
const emptyConsent: ConsentDraft = { guardian: false, text: false, image: false, photo: false }

interface PageDraft {
  pageId: string
  title: string
  text: string
  visualBrief: string
  prompt: string
  revision: number
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function StorybookEditor({ bookId, initialPageId, backends, modelError, onBack, onDeleted, onOpenSettings, onDirtyChange, dirtyRef }: {
  bookId: string; initialPageId: string | null; backends: Backend[]; modelError: string
  onBack: () => void; onDeleted: () => void; onOpenSettings: () => void
  onDirtyChange: (dirty: boolean) => void; dirtyRef: MutableRefObject<boolean>
}) {
  const { detail, error, connectionError, notice, busy, refresh, run } = useStorybook(bookId)
  const [draft, setDraft] = useState<{ value: StorybookSettings; revision: number } | null>(null)
  const [consentDraft, setConsentDraft] = useState<{ value: ConsentDraft; revision: number } | null>(null)
  const [pageDraft, setPageDraft] = useState<PageDraft | null>(null)
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [autoSaveError, setAutoSaveError] = useState('')
  const [revisions, setRevisions] = useState<{ items: StorybookPageRevision[]; totalImageBytes: number } | null>(null)
  const [showRevisions, setShowRevisions] = useState(false)
  const [showExport, setShowExport] = useState(false)
  const [showReader, setShowReader] = useState(false)
  const [lightboxState, setLightboxState] = useState<{ items: StorybookLightboxItem[]; index: number } | null>(null)
  const [ttsEngines, setTtsEngines] = useState<StorybookTtsEngineStatus[]>([])
  const [ttsLang, setTtsLang] = useState<StorybookLanguage>('zh-CN')
  const [ttsVoiceKey, setTtsVoiceKey] = useState('')
  const [ttsRate, setTtsRate] = useState(1.0)
  const [ttsAllowRemote, setTtsAllowRemote] = useState(false)
  const [ttsPreviewUrl, setTtsPreviewUrl] = useState('')
  const [ttsPreviewBusy, setTtsPreviewBusy] = useState(false)
  const [enAlias, setEnAlias] = useState('')
  const [trDraft, setTrDraft] = useState<{ pageId: string; title: string; text: string } | null>(null)
  const [pageId, setPageId] = useState(initialPageId)
  const [tab, setTab] = useState<'canvas' | 'pages' | 'settings'>('canvas')
  const [pastePurpose, setPastePurpose] = useState<'source' | 'reference'>('source')
  const settingsRef = useRef<HTMLElement>(null)
  const autoSaveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const pageDraftRef = useRef<PageDraft | null>(null)
  pageDraftRef.current = pageDraft
  const pasteHandlerRef = useRef<((event: ClipboardEvent) => void) | null>(null)

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => pasteHandlerRef.current?.(event)
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  useEffect(() => { if (tab === 'settings') settingsRef.current?.focus({ preventScroll: true }) }, [tab])
  const dirty = Boolean(draft || consentDraft || pageDraft)
  useEffect(() => {
    dirtyRef.current = dirty || busy
    onDirtyChange(dirty || busy)
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty || busy) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [dirty, busy, onDirtyChange, dirtyRef])

  const loadRevisions = useCallback(async (targetPageId: string) => {
    try {
      const res = await api.listStorybookPageRevisions(bookId, targetPageId)
      setRevisions({ items: res.revisions, totalImageBytes: res.totalImageBytes })
    } catch {
      setRevisions(null)
    }
  }, [bookId])

  const reloadTtsEngines = useCallback(() => {
    api.listStorybookTtsEngines().then((res) => {
      setTtsEngines(res.engines)
    }).catch(() => { /* optional until TTS panel used */ })
  }, [])

  useEffect(() => {
    let disposed = false
    api.listStorybookTtsEngines().then((res) => {
      if (disposed) return
      setTtsEngines(res.engines)
    }).catch(() => { /* optional until TTS panel used */ })
    return () => { disposed = true }
  }, [backends])

  const availableVoicesForLang = ttsEngines.flatMap((eng) => eng.voices.filter((v) => v.language === ttsLang))
  const selectedVoiceObj = availableVoicesForLang.find((v) => `${v.providerId}:${v.id}` === ttsVoiceKey) ?? availableVoicesForLang.find((v) => v.available) ?? availableVoicesForLang[0] ?? null
  const activeVoiceKey = selectedVoiceObj ? `${selectedVoiceObj.providerId}:${selectedVoiceObj.id}:r${ttsRate.toFixed(2)}` : ''

  useEffect(() => {
    if (!showRevisions || !detail) return
    const active = selectedPage(detail, pageId)
    if (active) void loadRevisions(active.id)
  }, [showRevisions, detail, pageId, loadRevisions])

  // Debounced auto-save for page text edits (600ms, serialized, optimistic-lock safe).
  const flushPageDraft = useCallback(async (markImageStale = false) => {
    const current = pageDraftRef.current
    if (!current || !detail) return
    const livePage = detail.pages.find((p) => p.id === current.pageId)
    if (!livePage) return
    const patch: Record<string, unknown> = {}
    if (current.title !== livePage.title) patch.title = current.title
    if (current.text !== livePage.text) patch.text = current.text
    if (current.visualBrief !== livePage.visualBrief) patch.visualBrief = current.visualBrief
    if (current.prompt !== livePage.prompt) patch.prompt = current.prompt
    if (markImageStale) patch.markImageStale = true
    if (!Object.keys(patch).length) {
      setPageDraft(null)
      return
    }
    setAutoSaveState('saving')
    setAutoSaveError('')
    try {
      await api.updateStorybookPage({
        bookId,
        pageId: current.pageId,
        expectedRevision: current.revision,
        patch,
      })
      setPageDraft((prev) => (prev && prev.pageId === current.pageId && prev.title === current.title && prev.text === current.text && prev.visualBrief === current.visualBrief && prev.prompt === current.prompt ? null : prev))
      setAutoSaveState('saved')
      await refresh()
      if (showRevisions) void loadRevisions(current.pageId)
    } catch (cause) {
      setAutoSaveState('error')
      setAutoSaveError(storybookError(cause))
    }
  }, [bookId, detail, refresh, showRevisions, loadRevisions])

  useEffect(() => {
    if (!pageDraft || busy || connectionError || draft || consentDraft) return
    const timer = setTimeout(() => {
      autoSaveQueueRef.current = autoSaveQueueRef.current.then(() => flushPageDraft(false))
    }, 700)
    return () => clearTimeout(timer)
  }, [pageDraft, busy, connectionError, draft, consentDraft, flushPageDraft])

  if (!detail) {
    return (
      <section className="pa-sb">
        <button type="button" className="pa-secondary-button" onClick={onBack}><ArrowLeft aria-hidden="true" size={18} />我的童话书</button>
        <p role={connectionError ? 'alert' : 'status'}>{connectionError || '正在读取作品与后台任务…'}</p>
        {connectionError && <button type="button" className="pa-primary-button" onClick={() => void refresh()}>重试连接</button>}
      </section>
    )
  }

  const { book, character, pages, tasks, progress, imageCapability, derivedStatus } = detail
  const settings = draft?.value ?? book.settings
  const layoutId: StorybookLayoutId = settings.pageLayout ?? 'portrait-4x5'
  const viewMode: StorybookViewMode = settings.viewMode ?? 'single'
  const layoutSpec = resolveLayoutSpec(layoutId)
  const consent = consentDraft?.value ?? book.consent ?? emptyConsent
  const page = selectedPage(detail, pageId)
  const ordered = [...pages].sort((a, b) => a.pageNo - b.pageNo)
  const storyPages = ordered.filter((p) => p.pageType === 'story')
  const index = ordered.findIndex(p => p.id === page?.id)
  const currentPageDraft = pageDraft?.pageId === page?.id ? pageDraft : null
  const revision = { bookId, expectedRevision: book.revision }
  const request = () => ({ ...revision, clientRequestId: crypto.randomUUID() })
  const blocked = busy || Boolean(connectionError)

  const generationReason = (action: 'character' | 'plan' | 'illustration' | 'verify') => {
    if (blocked) return '等待操作完成或恢复 Host 连接。'
    if (dirty) return '请先保存或放弃未保存的修改。'
    if (!backends.some(b => b.id === (action === 'plan' ? settings.textBackendId : settings.imageBackendId))) return '模型配置不可用，请前往模型设置。'
    return generationBlock(detail, action)
  }
  const characterReason = generationReason('character')
  const planReason = generationReason('plan')
  const illustrationReason = generationReason('illustration')
  const textBackend = backends.find(b => b.id === settings.textBackendId)
  const imageBackend = backends.find(b => b.id === settings.imageBackendId)
  const providerLabel = (backend: Backend | undefined, model: string) => backend ? `${backend.name}${backend.text?.provider ? ` / ${backend.text.provider}` : ''} · ${model}` : '未配置（不发送）'
  const hasActive = tasks.some(t => activeTask(t.status))
  const wizardStep = deriveWizardStep(detail)
  const latestPlanTask = tasks.filter(t => t.operation === 'plan').at(-1) ?? null
  const latestCharacterTask = tasks.filter(t => t.operation === 'character').at(-1) ?? null
  const stepFailure = !hasActive
    ? (wizardStep === 2 && !ordered.length && latestPlanTask?.status === 'failed'
      ? { op: 'plan' as const, message: latestPlanTask.errorMessage || '生成故事分镜失败，请检查文字模型配置或授权。' }
      : wizardStep === 1 && !character.referenceAssetId && latestCharacterTask?.status === 'failed'
        ? { op: 'character' as const, message: latestCharacterTask.errorMessage || '生成角色图失败，请检查图片模型配置或本机 ComfyUI 状态。' }
        : null)
    : null
  const fallbackTextBackend = backends.find(
    (b) => b.kind === 'llm-text' && b.id !== settings.textBackendId && !(b.text?.baseUrl && b.text.hasApiKey === false) && Boolean(b.text?.model || b.text?.models?.length),
  )
  const switchToFallbackTextAndPlan = () => {
    if (!fallbackTextBackend) return
    const nextModel = fallbackTextBackend.text?.model || fallbackTextBackend.text?.models?.[0] || ''
    if (!nextModel) return
    const nextSettings: StorybookSettings = { ...book.settings, textBackendId: fallbackTextBackend.id, textModel: nextModel }
    void run(async () => {
      saveLastModelPicks(nextSettings)
      const updated = await api.updateStorybook({ bookId, expectedRevision: book.revision, settings: nextSettings })
      const consented = await api.consentStorybook({
        bookId,
        expectedRevision: updated.revision,
        guardian: true,
        text: true,
        image: Boolean(updated.settings.imageBackendId),
        photo: Boolean(character.sourceAssetId),
      })
      await api.planStorybook({
        bookId,
        expectedRevision: consented.revision,
        clientRequestId: crypto.randomUUID(),
        replaceExisting: pages.length > 0,
      })
      return `已切换至「${fallbackTextBackend.name} · ${nextModel}」并重新生成故事分镜…`
    }, (msg) => msg, () => { setDraft(null); setConsentDraft(null) })
  }
  const canRetryPage = (id: string) => tasks.filter(task => task.pageId === id).at(-1)?.status === 'failed'
  const remaining = pages.filter(p => !['success', 'queued', 'running', 'paused'].includes(p.imageStatus) && !(p.imageStatus === 'failed' && canRetryPage(p.id)))
  const coverPage = ordered.find((p) => p.pageNo === 0) ?? null
  const needsConsent = !book.consent?.guardian || (Boolean(settings.textBackendId) && !book.consent?.text) || (Boolean(settings.imageBackendId) && !book.consent?.image)
  const needsCoverVerify = settings.consistency === 'reference' && imageCapability.supported && !imageCapability.verified

  const quickGrantConsent = () => {
    void run(
      () => api.consentStorybook({
        ...revision,
        guardian: true,
        text: Boolean(settings.textBackendId),
        image: Boolean(settings.imageBackendId),
        photo: Boolean(character.sourceAssetId),
      }),
      '已确认当前文字与图片模型授权，可直接继续下一步。',
      () => setConsentDraft(null),
    )
  }

  const lockAndPlan = () => {
    if (!character.referenceAssetId) return
    void run(async () => {
      const lockedBook = await api.lockStorybookCharacter({ ...revision, referenceAssetId: character.referenceAssetId! })
      if (lockedBook.consent?.text && lockedBook.settings.textBackendId && lockedBook.settings.textModel) {
        await api.planStorybook({
          bookId,
          expectedRevision: lockedBook.revision,
          clientRequestId: crypto.randomUUID(),
          replaceExisting: pages.length > 0,
        })
        return '角色已锁定，正在自动为您创作故事分镜…'
      }
      return '角色已锁定；请配置并授权文字模型后生成故事。'
    }, (msg) => msg)
  }

  const confirmAndGenerate = () => {
    if (!ordered.length) return
    if (needsCoverVerify && coverPage) {
      if (!window.confirm(`确认当前分镜并先生成封面页（同步验证参考图能力，仅 1 张图：${estimateImages(1, settings.imageUnitPrice)}）？封面成功后即可一键绘制其余正文页。`)) return
      void run(async () => {
        let rev = book.revision
        if (book.confirmedPlanRevision !== book.planRevision) {
          const confirmed = await api.confirmStorybookPlan({ bookId, expectedRevision: rev, planRevision: book.planRevision })
          rev = confirmed.revision
        }
        await api.generateStorybook({
          bookId,
          planRevision: book.planRevision,
          clientRequestId: crypto.randomUUID(),
          pageIds: [coverPage.id],
          allowFirstVerify: true,
        })
        return '分镜已确认，正在先绘制封面并验证参考图能力…'
      }, (msg) => msg)
      return
    }
    const targetPages = remaining.length ? remaining : ordered
    if (!window.confirm(`确认分镜并开始生成 ${targetPages.length} 张插画？${estimateImages(targetPages.length, settings.imageUnitPrice)}。`)) return
    void run(async () => {
      if (book.confirmedPlanRevision !== book.planRevision) {
        await api.confirmStorybookPlan({ bookId, expectedRevision: book.revision, planRevision: book.planRevision })
      }
      const res = await api.generateStorybook({
        bookId,
        planRevision: book.planRevision,
        clientRequestId: crypto.randomUUID(),
        pageIds: targetPages.map((p) => p.id),
      })
      return `分镜已确认，已入队 ${res.accepted} 张插画（跳过 ${res.skipped} 张）；后台会自动保存进度。`
    }, (msg) => msg)
  }

  const choosePage = (id: string) => {
    if (pageDraft && pageDraft.pageId !== id && !window.confirm('本页文字或提示词尚未保存，放弃修改并切页吗？')) return
    if (pageDraft?.pageId !== id) { setPageDraft(null); setAutoSaveError('') }
    setPageId(id); setTab('canvas')
  }

  const patchDraftField = (target: StorybookPageRecord, field: 'title' | 'text' | 'visualBrief' | 'prompt', value: string) => {
    const base: PageDraft = pageDraft?.pageId === target.id
      ? pageDraft
      : { pageId: target.id, title: target.title, text: target.text, visualBrief: target.visualBrief, prompt: target.prompt, revision: book.revision }
    const next = { ...base, [field]: value }
    const unchanged = next.title === target.title && next.text === target.text && next.visualBrief === target.visualBrief && next.prompt === target.prompt
    setPageDraft(unchanged ? null : next)
    setAutoSaveState('idle')
    setAutoSaveError('')
  }

  const changeSettings = (value: StorybookSettings) => {
    setDraft(settingsEqual(value, book.settings) ? null : { value, revision: draft?.revision ?? book.revision })
    if (value.textBackendId !== settings.textBackendId || value.textModel !== settings.textModel || value.imageBackendId !== settings.imageBackendId || value.imageModel !== settings.imageModel) {
      setConsentDraft({ value: { ...emptyConsent }, revision: book.revision })
    }
  }

  const updateLayoutPref = (patch: Partial<Pick<StorybookSettings, 'pageLayout' | 'viewMode'>>) => {
    if (blocked || dirty) return
    const nextSettings: StorybookSettings = { ...book.settings, ...patch }
    void run(() => api.updateStorybook({ bookId, expectedRevision: book.revision, settings: nextSettings }), '排版预览偏好已保存。')
  }

  const moveStoryPage = (storyId: string, delta: -1 | 1) => {
    const ids = storyPages.map((p) => p.id)
    const idx = ids.indexOf(storyId)
    const targetIdx = idx + delta
    if (idx < 0 || targetIdx < 0 || targetIdx >= ids.length) return
    const reordered = [...ids]
    const [moved] = reordered.splice(idx, 1)
    reordered.splice(targetIdx, 0, moved)
    void run(() => api.reorderStorybookPages({ ...revision, orderedPageIds: reordered }), '页面顺序已更新，页码已自动重排。')
  }

  const upload = (file: File | undefined, purpose: 'source' | 'reference') => {
    if (!file) return
    void run(async () => {
      const dataUrl = await readStorybookUpload(file)
      const uploaded = await api.uploadStorybook({ ...revision, purpose, dataUrl, guardian: true })
      // Uploading an optional photo implies user-authorized photo consent for character generation only.
      if (purpose === 'source') {
        await api.consentStorybook({
          bookId,
          expectedRevision: uploaded.revision,
          guardian: true,
          text: Boolean(uploaded.settings.textBackendId),
          image: Boolean(uploaded.settings.imageBackendId),
          photo: true,
        })
      }
      return uploaded
    }, purpose === 'source' ? '照片已净化保存并开启原照角色辅助授权（仅用于生成角色图）。' : '角色图已上传，确认满意后点上方「锁定角色并生成故事」。')
  }

  const canUploadCharacter = !blocked && !dirty && !hasActive && !character.lockedAt && Boolean(book.consent?.guardian)
  pasteHandlerRef.current = (event: ClipboardEvent) => {
    if (showExport || showReader || lightboxState) return
    const files = extractImageFilesFromClipboard(event.clipboardData)
    if (!files.length) return
    if (!canUploadCharacter) return
    event.preventDefault()
    upload(files[0], pastePurpose)
  }

  const regenerate = () => {
    if (!page) return
    if (!window.confirm(`生成${page.pageNo === 0 ? '封面' : `第 ${page.pageNo} 页`}插画？${estimateImages(1, settings.imageUnitPrice)}。重试也可能计费。`)) return
    if (page.imageStatus === 'failed' && canRetryPage(page.id)) {
      void run(() => api.controlStorybookTasks(bookId, 'retry', page.id), result => `已重试 ${result.changed} 个本页任务；其他页面不受影响。`)
    } else {
      void run(() => api.regenerateStorybookPage({ ...request(), pageId: page.id }), '本页任务已提交。结果由 Host 保存，可离开后重新打开。')
    }
  }

  const activeTitle = currentPageDraft?.title ?? page?.title ?? ''
  const activeText = currentPageDraft?.text ?? page?.text ?? ''
  const activeVisualBrief = currentPageDraft?.visualBrief ?? page?.visualBrief ?? ''
  const activePrompt = currentPageDraft?.prompt ?? page?.prompt ?? ''
  const typoCheck = page ? computePageTypography({ ...page, title: activeTitle, text: activeText }, settings.ageBand, layoutId) : null
  const spreads = buildSpreadPairs(ordered)
  const currentSpread = page ? spreads.find((s) => s.left?.id === page.id || s.right?.id === page.id) ?? spreads[0] : null
  const pageLightboxItems: StorybookLightboxItem[] = ordered
    .filter((p) => Boolean(p.imageAssetId))
    .map((p) => ({
      id: p.id,
      src: api.storybookAssetUrl(bookId, p.imageAssetId!),
      label: p.pageNo === 0 ? `封面 · ${p.title}` : `第 ${p.pageNo} 页 · ${p.title}`,
      caption: p.text,
    }))
  const openPageLightbox = (targetPageId: string) => {
    const idx = pageLightboxItems.findIndex((item) => item.id === targetPageId)
    if (idx >= 0) setLightboxState({ items: pageLightboxItems, index: idx })
  }

  const renderPaper = (p: StorybookPageRecord, isCurrent: boolean) => {
    const t = isCurrent ? activeTitle : p.title
    const body = isCurrent ? activeText : p.text
    const check = computePageTypography({ ...p, title: t, text: body }, settings.ageBand, layoutId)
    return (
      <article
        key={p.id}
        className={`pa-sb-paper ${layoutId === 'square' ? 'pa-sb-paper-square' : ''}`}
        aria-label={`${p.pageNo === 0 ? '封面' : `第 ${p.pageNo} 页`}预览`}
        onClick={() => { if (p.id !== page?.id) choosePage(p.id) }}
      >
        <div className="pa-sb-illustration">
          {p.imageAssetId ? (
            <button
              type="button"
              className="pa-sb-zoom-wrap"
              aria-label={`查看大图：${p.pageNo === 0 ? '封面' : `第 ${p.pageNo} 页`}`}
              onClick={(e) => { e.stopPropagation(); openPageLightbox(p.id) }}
            >
              <PrivateImage key={p.imageAssetId} bookId={bookId} assetId={p.imageAssetId} alt={p.visualBrief || t} />
              <span className="pa-sb-zoom-badge">
                <MagnifyingGlassPlus size={14} aria-hidden="true" />查看大图
              </span>
            </button>
          ) : (
            <div className="pa-sb-placeholder">
              <BookOpen aria-hidden="true" size={42} />
              <span>{imageStatusLabels[p.imageStatus]}</span>
              <small>插画将在这里呈现，不使用示例结果</small>
            </div>
          )}
        </div>
        <div className="pa-sb-paper-text" style={{ fontSize: `${Math.max(12, Math.round(check.fontSizePt * 1.15))}px` }}>
          <h3>{t}</h3>
          <p>{body}</p>
          <small>{p.pageNo === 0 ? '封面' : String(p.pageNo).padStart(2, '0')}</small>
        </div>
      </article>
    )
  }

  return (
    <section className="pa-sb" aria-label="童话书编辑器">
      <header className="pa-sb-heading">
        <div>
          <button type="button" className="pa-sb-back" onClick={onBack}><ArrowLeft size={18} aria-hidden="true" />我的童话书</button>
          <h1>{book.title || `${settings.protagonistName}的童话书`}</h1>
          <p role="status">
            <span className="pa-sb-status-inline" data-status={derivedStatus}>{derivedStatusLabels[derivedStatus]}</span> ·{' '}
            {autoSaveState === 'saving' ? '正在自动保存…' : dirty ? '有未保存修改' : `已保存 · ${formatLocalTime(book.updatedAt)}`} · 版本 {book.revision}
          </p>
        </div>
        <div className="pa-sb-actions">
          <button type="button" className="pa-secondary-button" disabled={busy} onClick={() => void refresh()}>刷新状态</button>
          <button type="button" className="pa-primary-button" disabled={blocked || !ordered.length} onClick={() => setShowExport(true)}>
            <Export size={16} aria-hidden="true" />导出 PDF / HTML / ZIP
          </button>
          <button type="button" className="pa-secondary-button" disabled={blocked || !ordered.length} onClick={() => setShowReader(true)}>
            <BookOpenText size={16} aria-hidden="true" />有声翻页阅读
          </button>
        </div>
      </header>

      {(error || connectionError || autoSaveError || stepFailure) && (
        <div role="alert" className="pa-sb-error">
          {error && <p>{error}</p>}
          {connectionError && <p>{connectionError}</p>}
          {autoSaveError && <p>自动保存失败：{autoSaveError}</p>}
          {stepFailure && (
            <p>
              {stepFailure.op === 'plan' ? `故事分镜生成失败（当前文字模型：${providerLabel(textBackend, settings.textModel)}）：` : `角色图生成失败（当前图片模型：${providerLabel(imageBackend, settings.imageModel)}）：`}
              {stepFailure.message}
            </p>
          )}
          <div className="pa-sb-actions">
            {autoSaveError && pageDraft && (
              <button type="button" className="pa-primary-button" onClick={() => void flushPageDraft(false)}>重试保存本页</button>
            )}
            {stepFailure && (
              <>
                {stepFailure.op === 'plan' && fallbackTextBackend && (
                  <button
                    type="button"
                    className="pa-primary-button"
                    disabled={blocked || dirty}
                    onClick={switchToFallbackTextAndPlan}
                  >
                    一键切换「{fallbackTextBackend.name}」并重新生成
                  </button>
                )}
                <button
                  type="button"
                  className={stepFailure.op === 'plan' && fallbackTextBackend ? 'pa-secondary-button' : 'pa-primary-button'}
                  disabled={blocked}
                  onClick={() => { setTab('settings'); settingsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}
                >
                  去左侧切换模型
                </button>
                <button type="button" className="pa-secondary-button" onClick={onOpenSettings}>打开模型设置中心</button>
              </>
            )}
            <button type="button" className="pa-secondary-button" disabled={busy} onClick={() => void refresh()}>刷新并核对版本</button>
          </div>
        </div>
      )}
      {notice && <p className="pa-sb-notice" role="status">{notice}</p>}

      <section className="pa-sb-wizard pa-panel" aria-label="4 步创作引导">
        <ol className="pa-sb-steps">
          {([
            [1, '1. 确认主角', 'settings'],
            [2, '2. 审核故事', 'pages'],
            [3, '3. 绘制插画', 'canvas'],
            [4, '4. 阅读导出', 'canvas'],
          ] as const).map(([stepNo, label, targetTab]) => (
            <li key={stepNo} data-state={wizardStep > stepNo ? 'done' : wizardStep === stepNo ? 'current' : 'todo'}>
              <button type="button" onClick={() => setTab(targetTab)}>
                {wizardStep > stepNo && <CheckCircle size={15} weight="fill" aria-hidden="true" />}
                <span>{label}</span>
              </button>
            </li>
          ))}
        </ol>
        <div className="pa-sb-wizard-cta">
          {needsConsent ? (
            <button type="button" className="pa-primary-button" disabled={blocked || dirty} onClick={quickGrantConsent}>
              <Sparkle size={16} aria-hidden="true" />一键确认模型授权并继续
            </button>
          ) : wizardStep === 1 ? (
            hasActive ? (
              <span className="pa-sb-hint" role="status">正在生成角色图，请稍候…</span>
            ) : character.referenceAssetId ? (
              <>
                <button type="button" className="pa-primary-button" disabled={blocked || dirty} onClick={lockAndPlan}>
                  <Sparkle size={16} aria-hidden="true" />锁定角色并生成故事
                </button>
                <button type="button" className="pa-secondary-button" disabled={Boolean(characterReason)} onClick={() => void run(() => api.generateStorybookCharacter(request()), '正在重新生成角色图…')}>
                  重画角色
                </button>
              </>
            ) : (
              <button type="button" className="pa-primary-button" disabled={Boolean(characterReason)} title={characterReason ?? undefined} onClick={() => void run(() => api.generateStorybookCharacter(request()), '角色任务已提交，稍后在左侧预览并锁定。')}>
                <Sparkle size={16} aria-hidden="true" />第 1 步：生成角色图
              </button>
            )
          ) : wizardStep === 2 ? (
            hasActive ? (
              <span className="pa-sb-hint" role="status">正在创作故事分镜，请稍候…</span>
            ) : ordered.length ? (
              <button type="button" className="pa-primary-button" disabled={blocked || dirty} onClick={confirmAndGenerate}>
                <Sparkle size={16} aria-hidden="true" />
                {needsCoverVerify ? '确认分镜，先画封面验证参考图' : `确认分镜并画全书（${remaining.length || ordered.length} 张）`}
              </button>
            ) : (
              <button type="button" className="pa-primary-button" disabled={Boolean(planReason)} title={planReason ?? undefined} onClick={() => void run(() => api.planStorybook({ ...request(), replaceExisting: false }), '正在创作故事与分镜…')}>
                <Sparkle size={16} aria-hidden="true" />第 2 步：生成故事与分镜
              </button>
            )
          ) : wizardStep === 3 ? (
            hasActive ? (
              <>
                <span className="pa-sb-hint" role="status">正在绘制插画 {progress.success}/{progress.total}…</span>
                <button type="button" className="pa-secondary-button" disabled={blocked} onClick={() => void run(() => api.controlStorybookTasks(bookId, 'pause'), res => `已暂停 ${res.changed} 个任务。`)}>暂停</button>
              </>
            ) : needsCoverVerify && coverPage ? (
              <button type="button" className="pa-primary-button" disabled={blocked || dirty} onClick={confirmAndGenerate}>
                <Sparkle size={16} aria-hidden="true" />先画封面并验证参考图
              </button>
            ) : remaining.length ? (
              <button type="button" className="pa-primary-button" disabled={Boolean(illustrationReason)} title={illustrationReason ?? undefined} onClick={confirmAndGenerate}>
                <Sparkle size={16} aria-hidden="true" />生成剩余 {remaining.length} 张插画
              </button>
            ) : tasks.some(t => t.status === 'failed') ? (
              <button type="button" className="pa-primary-button" disabled={blocked || dirty} onClick={() => void run(() => api.controlStorybookTasks(bookId, 'retry'), res => `已重试 ${res.changed} 个失败任务。`)}>
                重试失败插画（{progress.failed}）
              </button>
            ) : (
              <span className="pa-sb-hint">可逐页微调文字或重绘单页。</span>
            )
          ) : (
            <>
              <button type="button" className="pa-primary-button" onClick={() => setShowReader(true)}>
                <BookOpenText size={16} aria-hidden="true" />有声翻页阅读
              </button>
              <button type="button" className="pa-secondary-button" onClick={() => setShowExport(true)}>
                <Export size={16} aria-hidden="true" />导出 PDF / ZIP
              </button>
            </>
          )}
        </div>
      </section>

      <nav className="pa-sb-tabs" aria-label="编辑区域">
        {([['canvas', '当前页画布'], ['pages', '故事分镜'], ['settings', '主角与设置']] as const).map(([id, label]) => (
          <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>
        ))}
      </nav>

      <div className="pa-sb-workspace" data-tab={tab}>
        <section className="pa-sb-settings pa-panel" aria-label="主角与设置" ref={settingsRef} tabIndex={-1}>
          <h2>01 主角与故事</h2>
          {modelError && <p className="pa-sb-error">{modelError}</p>}
          <StorybookSetup settings={settings} onChange={changeSettings} backends={backends} disabled={blocked} lockCharacterFields={Boolean(character.lockedAt)} onOpenSettings={onOpenSettings} />
          {character.lockedAt && <p className="pa-sb-hint">角色已锁定（主角描述、年龄与画风已锁定，仍可直接更换文字/图片模型、页数或主题；需改主角时先在下方解锁）。</p>}
          <div className="pa-sb-actions">
            <button type="button" className="pa-primary-button" disabled={blocked || !draft} onClick={() => draft && void run(() => { saveLastModelPicks(draft.value); return api.updateStorybook({ bookId, expectedRevision: draft.revision, settings: draft.value }) }, '设置已保存。', () => { setDraft(null); setConsentDraft(null) })}>
              <FloppyDisk aria-hidden="true" size={16} />保存设置
            </button>
            <button type="button" className="pa-secondary-button" disabled={busy || !draft} onClick={() => { setDraft(null); setConsentDraft(null) }}>放弃设置修改</button>
          </div>

          <section className="pa-sb-section" aria-label="授权与隐私">
            {needsConsent ? (
              <div className="pa-sb-warning">
                <p>当前文字（{providerLabel(textBackend, settings.textModel)}）或图片（{providerLabel(imageBackend, settings.imageModel)}）模型尚未确认授权。</p>
                <button type="button" className="pa-primary-button" disabled={blocked || Boolean(draft)} onClick={quickGrantConsent}>一键确认当前模型授权</button>
              </div>
            ) : (
              <p className="pa-sb-notice">已授权当前文字与图片模型（{textBackend?.name || '—'} / {imageBackend?.name || '—'}）。</p>
            )}
            <details className="pa-sb-subdetails">
              <summary>展开精细授权与数据范围明细</summary>
              <p className="pa-sb-hint">文字处理：{providerLabel(textBackend, settings.textModel)}。仅接收虚构昵称、角色描述、故事设定；不发送原照。</p>
              <p className="pa-sb-hint">图片处理：{providerLabel(imageBackend, settings.imageModel)}。接收画面提示词及已确认角色图；原照仅用于角色图，不用于正文插画。</p>
              <fieldset disabled={blocked || Boolean(draft)} className="pa-sb-checks">
                <legend className="pa-visually-hidden">授权范围</legend>
                {([
                  ['guardian', '我是监护人或已获得合法授权，素材有权使用'],
                  ['text', '同意所选文字模型处理昵称与故事设定'],
                  ['image', '同意所选图片模型处理角色设定与角色图'],
                  ['photo', '同意将原照发送至所选图片模型，仅用于角色图（可选）'],
                ] as const).map(([key, label]) => (
                  <label key={key}>
                    <input type="checkbox" checked={consent[key]} onChange={e => setConsentDraft({ value: { guardian: consent.guardian, text: consent.text, image: consent.image, photo: consent.photo, [key]: e.target.checked }, revision: consentDraft?.revision ?? book.revision })} />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
              <div className="pa-sb-actions">
                <button type="button" className="pa-secondary-button" disabled={blocked || Boolean(draft) || !consentDraft} onClick={() => void run(() => api.consentStorybook({ ...revision, expectedRevision: consentDraft?.revision ?? book.revision, guardian: consent.guardian, text: consent.text, image: consent.image, photo: consent.photo }), '授权范围已保存。', () => setConsentDraft(null))}>保存精细授权</button>
                <button type="button" className="pa-secondary-button" disabled={busy || !consentDraft} onClick={() => setConsentDraft(null)}>放弃修改</button>
              </div>
            </details>
          </section>

          <section className="pa-sb-section" aria-label="角色确认">
            <h3>02 确认角色 {character.lockedAt ? '· 已锁定' : '· 待确认'}</h3>
            {character.referenceAssetId ? (
              <div className="pa-sb-character">
                <button
                  type="button"
                  className="pa-sb-zoom-wrap"
                  aria-label="查看大图：角色定妆图"
                  onClick={() => setLightboxState({
                    items: [{ id: character.referenceAssetId!, src: api.storybookAssetUrl(bookId, character.referenceAssetId!), label: `${settings.protagonistName} · 角色定妆图` }],
                    index: 0,
                  })}
                >
                  <PrivateImage bookId={bookId} assetId={character.referenceAssetId} alt="待确认的绘本角色图" />
                  <span className="pa-sb-zoom-badge">
                    <MagnifyingGlassPlus size={14} aria-hidden="true" />查看大图
                  </span>
                </button>
              </div>
            ) : <p className="pa-sb-empty-small">还没有角色图。可用文字生成，也可手动上传。</p>}
            {character.sourceAssetId && (
              <details>
                <summary>查看已上传原照（仅角色图使用）</summary>
                <div className="pa-sb-character"><PrivateImage bookId={bookId} assetId={character.sourceAssetId} alt="当前项目私有原照" /></div>
                <button type="button" className="pa-secondary-button" disabled={blocked || dirty || hasActive} onClick={() => window.confirm('删除本项目原照文件？不会改变已锁定角色图；旧备份及供应商副本不会同步删除。') && void run(() => api.removeStorybookSource(revision), '原照已移除。')}>移除原照</button>
              </details>
            )}
            <p className="pa-sb-hint">可上传或直接按 <strong>Ctrl+V</strong> 粘贴截图/复制的图片（PNG / JPEG / WebP，最大 10MB、长边 4096px）。Host 会重编码净化去除 EXIF/GPS；不接收 SVG 或远程 URL。</p>
            <div className="pa-sb-actions" role="group" aria-label="Ctrl+V 粘贴上传目标">
              <button
                type="button"
                className={pastePurpose === 'source' ? 'pa-primary-button' : 'pa-secondary-button'}
                aria-pressed={pastePurpose === 'source'}
                disabled={!canUploadCharacter}
                onClick={() => setPastePurpose('source')}
              >
                Ctrl+V 传为原照
              </button>
              <button
                type="button"
                className={pastePurpose === 'reference' ? 'pa-primary-button' : 'pa-secondary-button'}
                aria-pressed={pastePurpose === 'reference'}
                disabled={!canUploadCharacter}
                onClick={() => setPastePurpose('reference')}
              >
                Ctrl+V 传为角色图
              </button>
            </div>
            <label
              className="pa-sb-upload"
              onPaste={(e) => {
                const files = extractImageFilesFromClipboard(e.clipboardData)
                if (!files.length || !canUploadCharacter) return
                e.preventDefault(); e.stopPropagation()
                upload(files[0], 'source')
              }}
            >
              上传可选原照（支持 Ctrl+V）
              <input aria-label="上传可选原照" type="file" accept="image/png,image/jpeg,image/webp" disabled={!canUploadCharacter} onChange={e => { upload(e.target.files?.[0], 'source'); e.target.value = '' }} />
            </label>
            <label
              className="pa-sb-upload"
              onPaste={(e) => {
                const files = extractImageFilesFromClipboard(e.clipboardData)
                if (!files.length || !canUploadCharacter) return
                e.preventDefault(); e.stopPropagation()
                upload(files[0], 'reference')
              }}
            >
              手动上传角色图（支持 Ctrl+V）
              <input aria-label="手动上传角色图" type="file" accept="image/png,image/jpeg,image/webp" disabled={!canUploadCharacter} onChange={e => { upload(e.target.files?.[0], 'reference'); e.target.value = '' }} />
            </label>
            {!book.consent?.guardian && <p className="pa-sb-hint">先保存合法授权，才可上传素材。</p>}
            <button type="button" className="pa-primary-button" disabled={Boolean(characterReason)} title={characterReason ?? undefined} onClick={() => void run(() => api.generateStorybookCharacter(request()), '角色任务已提交，可在下方查看真实进度。')}>{character.referenceAssetId ? '重新生成角色图' : '生成角色图'}</button>
            {characterReason && <p className="pa-sb-hint">{characterReason}</p>}
            <p className={imageCapability.verified ? 'pa-sb-notice' : 'pa-sb-hint'}>参考图能力：{imageCapability.verified ? '当前模型已验证（所有作品自动复用）' : '首次生成封面时自动验证，无需额外浪费图片'}。</p>
            {character.lockedAt ? (
              <button type="button" className="pa-secondary-button" disabled={blocked || dirty || hasActive} onClick={() => window.confirm('解锁将使相关插画成为旧版本，并需要重新确认分镜。继续吗？') && void run(() => api.unlockStorybookCharacter(revision), '角色已解锁，请修改或重新确认。')}>解锁角色</button>
            ) : (
              <button type="button" className="pa-primary-button" disabled={blocked || dirty || hasActive || !character.referenceAssetId} onClick={lockAndPlan}>锁定角色并生成故事</button>
            )}
          </section>

          <section className="pa-sb-section">
            <h3>项目管理</h3>
            <p className="pa-sb-hint">移入回收站会停止活动任务；可在作品库回收站中恢复或永久清理。</p>
            <button type="button" className="pa-secondary-button" disabled={blocked || dirty} onClick={() => window.confirm('将这本童话书移入回收站并停止活动任务？可随时在回收站恢复或永久清理。') && void run(() => api.deleteStorybook(revision), '作品已移入回收站。', onDeleted)}>移入回收站</button>
          </section>
        </section>

        <section className="pa-sb-pages pa-panel" aria-label="故事分镜">
          <h2>03 故事分镜</h2>
          <p className="pa-sb-hint">封面 + {storyPages.length || settings.requestedPages} 页正文</p>
          <div className="pa-sb-actions">
            <button type="button" className="pa-secondary-button" disabled={Boolean(planReason)} title={planReason ?? undefined} onClick={() => {
              const replaceExisting = pages.length > 0
              if (replaceExisting && !window.confirm('重新生成故事将覆盖现有分镜，并使相关插画失效。建议先复制作品再重试。确定继续吗？')) return
              void run(() => api.planStorybook({ ...request(), replaceExisting }), '故事任务已提交。生成后请逐页审核，再确认分镜。')
            }}>{pages.length ? '重新生成故事' : '生成故事与分镜'}</button>
            {pages.length > 0 && (
              <button
                type="button"
                className="pa-secondary-button"
                disabled={blocked || dirty || hasActive || storyPages.length >= 40}
                onClick={() => void run(
                  () => api.insertStorybookPage({ ...revision, afterPageId: page?.id ?? null }),
                  result => `已插入第 ${result.page.pageNo} 页，可编辑正文与提示词后生成插画。`,
                  result => setPageId(result.page.id),
                )}
              >
                <Plus size={15} aria-hidden="true" />插入新页
              </button>
            )}
          </div>
          {planReason && <p className="pa-sb-hint">{planReason}</p>}
          {!hasActive && latestPlanTask?.status === 'failed' && !ordered.length && (
            <p className="pa-sb-warning" role="alert">
              上次生成失败：{latestPlanTask.errorMessage || '请检查文字模型授权或切换其他可用文字模型'}
            </p>
          )}

          {ordered.length ? (
            <ol className="pa-sb-page-list">
              {ordered.map((p) => {
                const storyIdx = storyPages.findIndex((s) => s.id === p.id)
                return (
                  <li key={p.id} className="pa-sb-page-row">
                    <button type="button" className="pa-sb-page" aria-current={page?.id === p.id ? 'page' : undefined} onClick={() => choosePage(p.id)}>
                      <span className="pa-sb-thumb">{p.imageAssetId ? <img src={api.storybookAssetUrl(bookId, p.imageAssetId)} loading="lazy" alt="" /> : <BookOpen aria-hidden="true" size={22} />}</span>
                      <span>
                        <strong>{p.pageNo === 0 ? '封面' : `第 ${p.pageNo} 页`}</strong>
                        <span>{p.title}</span>
                        <small data-status={p.imageStatus}>{imageStatusLabels[p.imageStatus]}</small>
                      </span>
                    </button>
                    {p.pageType === 'story' && (
                      <div className="pa-sb-page-tools" aria-label={`第 ${p.pageNo} 页排序与删除`}>
                        <button type="button" className="pa-sb-icon-btn" aria-label={`上移第 ${p.pageNo} 页`} disabled={blocked || dirty || hasActive || storyIdx <= 0} onClick={() => moveStoryPage(p.id, -1)}><ArrowUp size={14} aria-hidden="true" /></button>
                        <button type="button" className="pa-sb-icon-btn" aria-label={`下移第 ${p.pageNo} 页`} disabled={blocked || dirty || hasActive || storyIdx < 0 || storyIdx >= storyPages.length - 1} onClick={() => moveStoryPage(p.id, 1)}><ArrowDown size={14} aria-hidden="true" /></button>
                        <button
                          type="button"
                          className="pa-sb-icon-btn"
                          aria-label={`删除第 ${p.pageNo} 页`}
                          disabled={blocked || dirty || storyPages.length <= 1}
                          onClick={() => window.confirm(`删除第 ${p.pageNo} 页《${p.title}》？相关生成任务会被取消，后续页码会自动重排。`) && void run(() => api.deleteStorybookPage({ ...revision, pageId: p.id }), '页面已删除并重排页码。')}
                        >
                          <Trash size={14} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          ) : (
            <p className="pa-sb-empty-small">确认角色后，让文字模型写出封面与完整故事。</p>
          )}

          {pages.length > 0 && (
            <>
              <p className="pa-sb-hint">逐页核对标题、正文、角色与画面。正文是可选择的真实文字，不写入插画像素。</p>
              <button
                type="button"
                className="pa-primary-button"
                disabled={blocked || dirty || hasActive || !character.lockedAt || book.confirmedPlanRevision === book.planRevision}
                onClick={() => window.confirm('已审核封面和所有正文页，确认当前分镜用于付费插画生成？') && void run(() => api.confirmStorybookPlan({ ...revision, planRevision: book.planRevision }), '当前分镜已确认，可以生成插画。')}
              >
                {book.confirmedPlanRevision === book.planRevision ? '分镜已确认' : '审核完成，确认分镜'}
              </button>
            </>
          )}
        </section>

        <section className="pa-sb-canvas-area" aria-label="当前页画布">
          <header className="pa-sb-canvas-head">
            <div>
              <h2>{page ? (page.pageNo === 0 ? '封面' : `第 ${page.pageNo} 页`) : '当前页画布'}</h2>
              {page && <span data-status={page.imageStatus}>{imageStatusLabels[page.imageStatus]} · {layoutSpec.label}</span>}
            </div>
            {ordered.length > 0 && (
              <div className="pa-sb-actions">
                <select
                  aria-label="排版比例"
                  value={layoutId}
                  disabled={blocked || dirty}
                  onChange={(e) => updateLayoutPref({ pageLayout: e.target.value as StorybookLayoutId })}
                >
                  {Object.values(STORYBOOK_LAYOUTS).map((spec) => (
                    <option key={spec.id} value={spec.id}>{spec.label}</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="pa-secondary-button"
                  aria-pressed={viewMode === 'spread'}
                  disabled={blocked || dirty}
                  onClick={() => updateLayoutPref({ viewMode: viewMode === 'spread' ? 'single' : 'spread' })}
                >
                  {viewMode === 'spread' ? '切回单页' : '双页对页预览'}
                </button>
                {page?.imageAssetId && (
                  <button
                    type="button"
                    className="pa-secondary-button"
                    onClick={() => openPageLightbox(page.id)}
                  >
                    <MagnifyingGlassPlus size={16} aria-hidden="true" />查看大图
                  </button>
                )}
              </div>
            )}
          </header>

          {initialPageId && !pages.some(p => p.id === initialPageId) && <p className="pa-sb-warning">任务原页面不在当前分镜中，已显示当前版本首张页面。</p>}

          {page ? (
            <>
              {viewMode === 'spread' && currentSpread && !currentSpread.isCover ? (
                <div className="pa-sb-spread">
                  {currentSpread.left ? renderPaper(currentSpread.left, currentSpread.left.id === page.id) : <div className="pa-sb-paper pa-sb-paper-blank" />}
                  {currentSpread.right ? renderPaper(currentSpread.right, currentSpread.right.id === page.id) : <div className="pa-sb-paper pa-sb-paper-blank" />}
                </div>
              ) : (
                renderPaper(page, true)
              )}

              {typoCheck && (
                <p className={typoCheck.overflowed ? 'pa-sb-error' : typoCheck.exceedsAgeRange ? 'pa-sb-warning' : 'pa-sb-hint'}>
                  本页 {typoCheck.cjk} 汉字 / {typoCheck.words} 英文词（排版字号 {typoCheck.fontSizePt}pt · 适龄建议 {typoCheck.recommendedRange.label}）
                  {typoCheck.suggestion ? `。${typoCheck.suggestion}` : ''}
                </p>
              )}

              {page.lastError && <p className="pa-sb-error" role="alert">本页生成失败：{page.lastError}</p>}
              {page.imageStatus !== 'success' && page.imageAssetId && <p className="pa-sb-warning">当前显示的是保留的旧图，不代表本次生成已完成。</p>}

              <nav className="pa-sb-page-nav" aria-label="画布翻页">
                <button type="button" className="pa-secondary-button" disabled={index <= 0} onClick={() => choosePage(ordered[index - 1].id)}><CaretLeft aria-hidden="true" size={18} />上一页</button>
                <span>{index + 1} / {ordered.length}</span>
                <button type="button" className="pa-secondary-button" disabled={index >= ordered.length - 1} onClick={() => choosePage(ordered[index + 1].id)}>下一页<CaretRight aria-hidden="true" size={18} /></button>
              </nav>

              <section className="pa-sb-prompt pa-panel" aria-label="单页正文与插画编辑">
                <h3>单页正文编辑（自动保存，不重绘插画）</h3>
                <div className="pa-sb-fields">
                  <label>
                    本页标题
                    <input
                      value={activeTitle}
                      maxLength={120}
                      disabled={blocked}
                      onChange={(e) => patchDraftField(page, 'title', e.target.value)}
                    />
                  </label>
                  <label>
                    本页故事正文
                    <textarea
                      rows={4}
                      value={activeText}
                      maxLength={1000}
                      disabled={blocked}
                      onChange={(e) => patchDraftField(page, 'text', e.target.value)}
                    />
                  </label>
                </div>
                <div className="pa-sb-actions">
                  <button type="button" className="pa-primary-button" disabled={blocked || !currentPageDraft} onClick={() => void flushPageDraft(false)}>
                    <FloppyDisk size={16} aria-hidden="true" />立即保存正文
                  </button>
                  {page.imageAssetId && currentPageDraft && (currentPageDraft.text !== page.text || currentPageDraft.title !== page.title) && (
                    <button type="button" className="pa-secondary-button" disabled={blocked} onClick={() => void flushPageDraft(true)}>
                      保存并标记插画需重绘
                    </button>
                  )}
                  <button type="button" className="pa-secondary-button" disabled={busy || !currentPageDraft} onClick={() => { setPageDraft(null); setAutoSaveError('') }}>撤销未保存修改</button>
                  <button type="button" className="pa-primary-button" disabled={Boolean(illustrationReason) || activeTask(page.imageStatus)} title={illustrationReason ?? undefined} onClick={regenerate}>
                    {page.imageStatus === 'failed' ? '重试本页' : page.imageAssetId ? '重新绘制本页' : '生成本页插画'}
                  </button>
                </div>

                <details className="pa-sb-subdetails">
                  <summary>画面说明与插画提示词编辑</summary>
                  <div className="pa-sb-fields">
                    <label>
                      画面说明
                      <textarea rows={3} value={activeVisualBrief} maxLength={4000} disabled={blocked || activeTask(page.imageStatus)} onChange={(e) => patchDraftField(page, 'visualBrief', e.target.value)} />
                    </label>
                    <label>
                      本页插画提示词
                      <textarea rows={4} value={activePrompt} maxLength={4000} disabled={blocked || activeTask(page.imageStatus)} onChange={(e) => patchDraftField(page, 'prompt', e.target.value)} />
                    </label>
                  </div>
                  <p className="pa-sb-hint">修改画面说明或提示词会将本页插画标为旧版本，不会覆盖已有图片；请勿要求图片模型绘制文字。</p>
                </details>

                <details
                  className="pa-sb-subdetails"
                  open={showRevisions}
                  onToggle={(e) => {
                    const isOpen = (e.currentTarget as HTMLDetailsElement).open
                    setShowRevisions(isOpen)
                    if (isOpen && page) void loadRevisions(page.id)
                  }}
                >
                  <summary><ClockCounterClockwise size={15} aria-hidden="true" />页面历史版本与恢复</summary>
                  {revisions ? (
                    revisions.items.length ? (
                      <>
                        <p className="pa-sb-hint">最多保留最近 20 个版本，当前历史插画占用约 {formatBytes(revisions.totalImageBytes)}。</p>
                        <ul className="pa-sb-task-list">
                          {revisions.items.map((rev) => (
                            <li key={rev.id}>
                              <strong>版本 #{rev.revisionNo}</strong>
                              <span>{rev.title} · {rev.imageAssetId ? '含历史插画' : '仅文字'}</span>
                              <small>{formatLocalTime(rev.createdAt)}</small>
                              <button
                                type="button"
                                className="pa-secondary-button"
                                disabled={blocked || dirty || activeTask(page.imageStatus)}
                                onClick={() => window.confirm(`恢复第 ${page.pageNo} 页到历史版本 #${rev.revisionNo}？当前内容会先存入历史以便再次撤销。`) && void run(() => api.restoreStorybookPageRevision({ ...revision, pageId: page.id, revisionNo: rev.revisionNo }), `已恢复到历史版本 #${rev.revisionNo}。`, () => void loadRevisions(page.id))}
                              >
                                恢复此版本
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : <p className="pa-sb-hint">本页还没有历史修改记录。</p>
                  ) : <p className="pa-sb-hint">正在加载历史版本…</p>}
                </details>

                {(() => {
                  const pageTr = (detail.translations ?? []).find((t) => t.pageId === page.id && t.language === 'en-US')
                  const curTrTitle = trDraft?.pageId === page.id ? trDraft.title : (pageTr?.title ?? '')
                  const curTrText = trDraft?.pageId === page.id ? trDraft.text : (pageTr?.text ?? '')
                  const pageAudios = (detail.audio ?? []).filter((a) => a.pageId === page.id)
                  const matchingAudio = pageAudios.find((a) => {
                    if (a.language !== ttsLang || a.status !== 'success' || !a.audioAssetId) return false
                    const expectedRev = ttsLang === 'zh-CN' ? page.textRevision : (pageTr?.translationRevision ?? -1)
                    return a.sourceTextRevision === expectedRev
                  })
                  return (
                    <>
                      <details className="pa-sb-subdetails">
                        <summary><Translate size={15} aria-hidden="true" />中英双语翻译（复用文字模型）</summary>
                        <div className="pa-sb-fields">
                          <label>
                            主角英文拼写（可选，全书统一）
                            <input value={enAlias} maxLength={40} disabled={blocked} placeholder="例如 Little Star" onChange={(e) => setEnAlias(e.target.value)} />
                          </label>
                          <div className="pa-sb-actions">
                            <button
                              type="button"
                              className="pa-secondary-button"
                              disabled={blocked || dirty || !book.consent?.text || !settings.textBackendId}
                              onClick={() => void run(() => api.translateStorybook({ bookId, targetLanguage: 'en-US', pageIds: [page.id], protagonistAlias: enAlias || undefined, clientRequestId: crypto.randomUUID(), force: true }), '本页英文翻译任务已入队。')}
                            >
                              AI 翻译本页为英文
                            </button>
                            <button
                              type="button"
                              className="pa-secondary-button"
                              disabled={blocked || dirty || !book.consent?.text || !settings.textBackendId}
                              onClick={() => void run(() => api.translateStorybook({ bookId, targetLanguage: 'en-US', protagonistAlias: enAlias || undefined, clientRequestId: crypto.randomUUID() }), res => `已提交 ${res.accepted} 页英文翻译（跳过 ${res.skipped} 页已最新）。`)}
                            >
                              批量翻译全书为英文
                            </button>
                          </div>
                          {pageTr && (
                            <p className={pageTr.status === 'stale' ? 'pa-sb-warning' : pageTr.status === 'failed' ? 'pa-sb-error' : 'pa-sb-hint'}>
                              译文状态：{imageStatusLabels[pageTr.status]}{pageTr.sourceTextRevision !== page.textRevision ? '（原文已修改，建议重新翻译）' : ''}{pageTr.lastError ? ` · ${pageTr.lastError}` : ''}
                            </p>
                          )}
                          <label>
                            英文标题（可直接编辑，仅失效英文语音）
                            <input
                              value={curTrTitle}
                              maxLength={180}
                              disabled={blocked}
                              placeholder="English page title"
                              onChange={(e) => setTrDraft({ pageId: page.id, title: e.target.value, text: curTrText })}
                            />
                          </label>
                          <label>
                            英文正文
                            <textarea
                              rows={3}
                              value={curTrText}
                              maxLength={1600}
                              disabled={blocked}
                              placeholder="English story paragraph"
                              onChange={(e) => setTrDraft({ pageId: page.id, title: curTrTitle, text: e.target.value })}
                            />
                          </label>
                          <div className="pa-sb-actions">
                            <button
                              type="button"
                              className="pa-primary-button"
                              disabled={blocked || !trDraft || trDraft.pageId !== page.id || !curTrTitle.trim() || !curTrText.trim()}
                              onClick={() => trDraft && void run(() => api.updateStorybookTranslation({ ...revision, pageId: page.id, language: 'en-US', title: trDraft.title, text: trDraft.text }), '英文译文已保存（原中文正文与插画未改变）。', () => setTrDraft(null))}
                            >
                              保存英文译文
                            </button>
                            {trDraft && <button type="button" className="pa-secondary-button" onClick={() => setTrDraft(null)}>放弃译文修改</button>}
                          </div>
                        </div>
                      </details>

                      <details className="pa-sb-subdetails">
                        <summary><SpeakerHigh size={15} aria-hidden="true" />有声绘本配音（TTS 逐页合成与缓存）</summary>
                        <div className="pa-sb-fields">
                          <div className="pa-sb-actions">
                            <button type="button" className="pa-secondary-button" onClick={onOpenSettings}>配置自定义 TTS（含本机 AI 配音）</button>
                            <button type="button" className="pa-secondary-button" onClick={reloadTtsEngines}>刷新语音引擎</button>
                          </div>
                          {ttsEngines.map((eng) => (
                            <p key={eng.id} className={eng.available ? 'pa-sb-hint' : 'pa-sb-warning'}>
                              <strong>{eng.label}</strong>：{eng.available ? '可用' : '不可用'} — {eng.hint}
                            </p>
                          ))}
                          <div className="pa-sb-field-pair">
                            <label>
                              朗读语言
                              <select value={ttsLang} onChange={(e) => { setTtsLang(e.target.value as StorybookLanguage); setTtsVoiceKey(''); setTtsPreviewUrl('') }}>
                                <option value="zh-CN">简体中文朗读</option>
                                <option value="en-US">English 朗读（匹配英文音色）</option>
                              </select>
                            </label>
                            <label>
                              语速（{ttsRate.toFixed(2)}x）
                              <input type="range" min="0.8" max="1.2" step="0.05" value={ttsRate} onChange={(e) => setTtsRate(Number(e.target.value))} />
                            </label>
                          </div>
                          <label>
                            选择音色（严格按语言匹配）
                            <select
                              value={selectedVoiceObj ? `${selectedVoiceObj.providerId}:${selectedVoiceObj.id}` : ''}
                              onChange={(e) => { setTtsVoiceKey(e.target.value); setTtsPreviewUrl('') }}
                            >
                              {availableVoicesForLang.length ? availableVoicesForLang.map((v) => (
                                <option key={`${v.providerId}:${v.id}`} value={`${v.providerId}:${v.id}`} disabled={!v.available}>
                                  {v.label}{v.available ? '' : '（未安装）'}
                                </option>
                              )) : <option value="">当前语言暂无已安装音色</option>}
                            </select>
                          </label>
                          {selectedVoiceObj && !selectedVoiceObj.isLocal && (
                            <label className="pa-sb-inline-check">
                              <input type="checkbox" checked={ttsAllowRemote} onChange={(e) => setTtsAllowRemote(e.target.checked)} />
                              <span>我知晓此音色为远程在线服务，同意将故事正文发送至该语音服务处理</span>
                            </label>
                          )}
                          <div className="pa-sb-actions">
                            <button
                              type="button"
                              className="pa-secondary-button"
                              disabled={ttsPreviewBusy || !selectedVoiceObj?.available || !activeVoiceKey}
                              onClick={async () => {
                                if (!activeVoiceKey) return
                                setTtsPreviewBusy(true)
                                try {
                                  const sample = ttsLang === 'en-US'
                                    ? (pageTr?.text?.slice(0, 120) || 'Once upon a time, a little star walked into the warm forest.')
                                    : (page.text.slice(0, 120) || '很久以前，小星走进了温暖的魔法森林。')
                                  const res = await api.previewStorybookTts({ text: sample, language: ttsLang, voiceKey: activeVoiceKey })
                                  setTtsPreviewUrl(res.dataUrl)
                                } catch (cause) {
                                  window.alert(storybookError(cause))
                                } finally {
                                  setTtsPreviewBusy(false)
                                }
                              }}
                            >
                              {ttsPreviewBusy ? '试听合成中…' : '试听当前音色'}
                            </button>
                            <button
                              type="button"
                              className="pa-primary-button"
                              disabled={blocked || dirty || !selectedVoiceObj?.available || !activeVoiceKey || (!selectedVoiceObj.isLocal && !ttsAllowRemote)}
                              onClick={() => void run(() => api.narrateStorybook({ bookId, language: ttsLang, voiceKey: activeVoiceKey, pageIds: [page.id], clientRequestId: crypto.randomUUID(), allowRemote: ttsAllowRemote, force: true }), '本页语音合成任务已提交。')}
                            >
                              生成本页语音
                            </button>
                            <button
                              type="button"
                              className="pa-secondary-button"
                              disabled={blocked || dirty || !selectedVoiceObj?.available || !activeVoiceKey || (!selectedVoiceObj.isLocal && !ttsAllowRemote)}
                              onClick={() => void run(() => api.narrateStorybook({ bookId, language: ttsLang, voiceKey: activeVoiceKey, clientRequestId: crypto.randomUUID(), allowRemote: ttsAllowRemote }), res => `已入队 ${res.accepted} 页语音（命中缓存跳过 ${res.skipped} 页）。`)}
                            >
                              批量配音全书
                            </button>
                          </div>
                          {ttsPreviewUrl && (
                            <div>
                              <span className="pa-sb-hint">音色试听：</span>
                              <audio controls src={ttsPreviewUrl} />
                            </div>
                          )}
                          {matchingAudio?.audioAssetId ? (
                            <div>
                              <p className="pa-sb-notice">当前页已有匹配语音（{(matchingAudio.durationMs / 1000).toFixed(1)} 秒）</p>
                              <audio controls preload="none" src={api.storybookAssetUrl(bookId, matchingAudio.audioAssetId)} />
                            </div>
                          ) : (
                            <p className="pa-sb-hint">本页尚无与当前正文版本匹配的 {ttsLang} 语音。</p>
                          )}
                          {(() => {
                            const narrationTasks = tasks.filter((t) => t.operation === 'narration')
                            const okCount = narrationTasks.filter((t) => t.status === 'success').length
                            const failCount = narrationTasks.filter((t) => t.status === 'failed').length
                            const runCount = narrationTasks.filter((t) => activeTask(t.status)).length
                            const statusText = (s: string) => ({ queued: '排队中', running: '合成中', paused: '已暂停', success: '成功', failed: '失败', cancelled: '已取消' })[s] ?? s
                            return (
                              <div className="pa-sb-tts-log">
                                <div className="pa-sb-heading">
                                  <span className="pa-sb-hint">
                                    配音任务日志（本机 TTS 自动 1 并发串行防卡顿）：成功 {okCount} · 失败 {failCount} · 队列中 {runCount}（完整日志见左侧「生成记录 → 语音」）
                                  </span>
                                  {failCount > 0 && (
                                    <button
                                      type="button"
                                      className="pa-secondary-button"
                                      disabled={blocked || dirty}
                                      onClick={() => void run(() => api.controlStorybookTasks(bookId, 'retry'), res => `已重试 ${res.changed} 个失败任务。`)}
                                    >
                                      重试失败配音
                                    </button>
                                  )}
                                </div>
                                {narrationTasks.length > 0 && (
                                  <ul className="pa-sb-task-list">
                                    {[...narrationTasks].reverse().slice(0, 12).map((task) => {
                                      const target = pages.find((p) => p.id === task.pageId)
                                      const pageAudio = (detail.audio ?? []).find((a) => a.pageId === task.pageId && a.status === 'success')
                                      return (
                                        <li key={task.id}>
                                          <strong>{target ? (target.pageNo === 0 ? '封面' : `第 ${target.pageNo} 页`) : '配音'}</strong>
                                          <span data-status={task.status}>{statusText(task.status)}</span>
                                          {task.status === 'success' && pageAudio && <small>{(pageAudio.durationMs / 1000).toFixed(1)} 秒</small>}
                                          <small>{formatLocalTime(task.createdAt)} · 尝试 {task.attempt}</small>
                                          {task.errorMessage && <p className="pa-sb-error">{task.errorMessage}</p>}
                                        </li>
                                      )
                                    })}
                                  </ul>
                                )}
                              </div>
                            )
                          })()}
                        </div>
                      </details>
                    </>
                  )
                })()}
              </section>
            </>
          ) : (
            <div className="pa-sb-empty pa-sb-empty-canvas">
              <BookOpen size={56} aria-hidden="true" />
              <h2>每一页，都留给真实的故事</h2>
              <p>先设置主角并锁定角色图，再生成故事。审核完成后，封面与正文会逐页出现在这里。</p>
              <button type="button" className="pa-secondary-button" onClick={() => { setTab('settings'); settingsRef.current?.focus({ preventScroll: true }) }}>从主角设置开始</button>
            </div>
          )}
          {illustrationReason && <p className="pa-sb-hint">{illustrationReason}</p>}
        </section>
      </div>

      <footer className="pa-sb-progress pa-panel" aria-label="全书任务状态">
        <div>
          <strong>插画 {progress.success}/{progress.total} 张成功</strong>
          <p role="status">{progress.active} 个活动任务 · {progress.failed} 页失败 · {progress.stale} 页旧版本</p>
          <progress max={Math.max(1, progress.total)} value={progress.success} aria-label="全书成功插画进度" />
        </div>
        <div className="pa-sb-actions">
          <button type="button" className="pa-primary-button" disabled={Boolean(illustrationReason) || !remaining.length} title={illustrationReason ?? undefined} onClick={() => window.confirm(`生成 ${remaining.length} 张缺失或过期插画？失败任务请使用「重试失败」。${estimateImages(remaining.length, settings.imageUnitPrice)}。`) && void run(() => api.generateStorybook({ bookId, planRevision: book.planRevision, clientRequestId: crypto.randomUUID(), pageIds: remaining.map(p => p.id) }), result => `已接收 ${result.accepted} 页，跳过 ${result.skipped} 页；结果以 Host 进度为准。`)}>
            批量生成插画（{remaining.length}）
          </button>
          {(['pause', 'resume', 'cancel', 'retry'] as const).map(action => (
            <button
              type="button"
              key={action}
              className="pa-secondary-button"
              disabled={blocked || (action === 'retry' || action === 'resume' ? dirty : false) || (action === 'retry' ? !tasks.some(t => t.status === 'failed') : action === 'resume' ? !tasks.some(t => t.status === 'paused') : action === 'pause' ? !tasks.some(t => t.status === 'running' || t.status === 'queued') : !hasActive)}
              onClick={() => {
                if ((action === 'cancel' || action === 'retry' || action === 'resume') && !window.confirm(action === 'cancel' ? '取消整书活动任务？已提交到供应商的调用可能仍收费。' : '继续或重试任务可能产生模型费用，确认使用当前已授权配置？')) return
                void run(() => api.controlStorybookTasks(bookId, action), result => `已处理 ${result.changed} 个任务。`)
              }}
            >
              {({ pause: '暂停', resume: '继续', cancel: '取消', retry: '重试失败' })[action]}
            </button>
          ))}
        </div>
        <p className="pa-sb-hint">预计初次制作 {estimateImages(settings.requestedPages + 2, settings.imageUnitPrice)}：1 张角色图 + 1 张封面 + {settings.requestedPages} 张正文。本机 ComfyUI 与本机 TTS 自动 1 并发串行执行（云端图片最多 2 并发）；关闭页面不会停止 Host 任务。</p>
        <details>
          <summary>后台任务记录（{tasks.length}）</summary>
          {tasks.length ? (
            <ul className="pa-sb-task-list">
              {[...tasks].reverse().map(task => {
                const target = pages.find((p) => p.id === task.pageId)
                const statusLabel = ({ queued: '排队中', running: '进行中', paused: '已暂停', success: '成功', failed: '失败', cancelled: '已取消' })[task.status] ?? task.status
                return (
                  <li key={task.id}>
                    <strong>{({ character: '角色 / 能力验证', plan: '故事分镜', illustration: '插画', translation: '双语翻译', narration: '有声朗读' })[task.operation]}{target ? ` · ${target.pageNo === 0 ? '封面' : `第 ${target.pageNo} 页`}` : ''}</strong>
                    <span data-status={task.status}>{statusLabel}</span>
                    <small>{formatLocalTime(task.createdAt)} · 尝试 {task.attempt} · 重试 {task.retryCount}</small>
                    {task.pageId && <button type="button" className="pa-secondary-button" disabled={!pages.some(p => p.id === task.pageId)} onClick={() => choosePage(task.pageId!)}>定位页面</button>}
                    {task.errorMessage && <p className="pa-sb-error">{task.errorMessage}</p>}
                  </li>
                )
              })}
            </ul>
          ) : <p>还没有提交任务。</p>}
        </details>
      </footer>

      {showExport && (
        <StorybookExportDialog
          detail={detail}
          onClose={() => setShowExport(false)}
          onExported={refresh}
        />
      )}

      {showReader && (
        <StorybookReader
          detail={detail}
          onClose={() => { setShowReader(false); void refresh() }}
        />
      )}
      {lightboxState && (
        <StorybookLightbox
          items={lightboxState.items}
          initialIndex={lightboxState.index}
          onClose={() => setLightboxState(null)}
        />
      )}
    </section>
  )
}
