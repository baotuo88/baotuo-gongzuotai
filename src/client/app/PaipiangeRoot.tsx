import { CheckCircle, CloudArrowUp, X } from '@phosphor-icons/react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { inspirations, quickActions, type PageId, type StudioId } from './data'
import {
  loadCreations,
  removeCreation,
  saveCreation as persistCreation,
  saveStudioDraft,
  setStatus,
  type CreationDraft,
  type CreationRecord,
  type CreationStatus,
} from './workspaceStore'
import { Sidebar, Topbar } from './chrome'
import { HomePage } from './HomePage'
import type { StorybookTarget } from './storybook/StorybookPage'
import { ErrorBoundary } from './ErrorBoundary'
import type { TaskRecord } from './hostClient'
import type { ToastState } from './primitives'
import { resolveTaskResume, storedTaskOrigin } from './taskResume'
import { assetUrl, getHomeCarousel, listTemplates, type TemplateRecord } from './hostClient'
import { HERO_BG } from './heroBackground'
import { DEFAULT_REMOTE_CAROUSEL } from './defaultCarousel'
import type { PromptPreset } from './promptLibrary/catalog'

const StudioPage = lazy(() => import('./StudioPage').then((module) => ({ default: module.StudioPage })))
const CreateHub = lazy(() => import('./WorkspacePage').then((module) => ({ default: module.CreateHub })))
const WorkspacePage = lazy(() => import('./WorkspacePage').then((module) => ({ default: module.WorkspacePage })))
const GraphicStudioPage = lazy(() => import('./graphicStudio/GraphicStudioPage').then((module) => ({ default: module.GraphicStudioPage })))
const StorybookPage = lazy(() => import('./storybook/StorybookPage').then((module) => ({ default: module.StorybookPage })))
const ComicStudioPage = lazy(() => import('./comicStudio/ComicStudioPage').then((module) => ({ default: module.ComicStudioPage })))

export function PaipiangeRoot() {
  const [activePage, setActivePage] = useState<PageId>('home')
  const [studio, setStudio] = useState<StudioId | null>(null)
  const [selectedCreation, setSelectedCreation] = useState<CreationRecord | null>(null)
  const [creations, setCreations] = useState<CreationRecord[]>([])
  const [storageSource, setStorageSource] = useState<'host' | 'local' | 'loading'>('loading')
  const [activeCategory, setActiveCategory] = useState('热门推荐')
  const [inspirationIndex, setInspirationIndex] = useState(0)
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [carouselImages, setCarouselImages] = useState<string[]>([])
  const [carouselIntervalMs, setCarouselIntervalMs] = useState<number | undefined>(undefined)
  const [homeTemplates, setHomeTemplates] = useState<TemplateRecord[]>([])
  const [theme, setTheme] = useState<string>(() => {
    if (typeof window === 'undefined') return 'amber'
    return window.localStorage.getItem('paipiange.theme') ?? 'amber'
  })
  const [toast, setToast] = useState<ToastState | null>(null)
  const [templateResumeTask, setTemplateResumeTask] = useState<TaskRecord | null>(null)
  const [studioResumeTask, setStudioResumeTask] = useState<TaskRecord | null>(null)
  const [studioInitialPrompt, setStudioInitialPrompt] = useState<string | null>(null)
  const mainRef = useRef<HTMLElement>(null)
  const [storybookTarget, setStorybookTarget] = useState<StorybookTarget | null>(null)
  const [storybookVisit, setStorybookVisit] = useState(0)
  const [comicTargetProjectId, setComicTargetProjectId] = useState<string | null>(null)
  const storybookDirty = useRef(false)
  const markStorybookDirty = useCallback((dirty: boolean) => { storybookDirty.current = dirty }, [])
  const graphicLeave = useRef<(() => Promise<boolean>) | null>(null)
  const leavingGraphic = useRef(false)
  const canLeaveStudio = async () => {
    if (graphicLeave.current) {
      if (leavingGraphic.current) return false
      leavingGraphic.current = true
      try { return await graphicLeave.current() }
      finally { leavingGraphic.current = false }
    }
    if (!storybookDirty.current) return true
    if (!window.confirm('童话书有未保存修改或正在提交的操作。确定离开？未保存编辑会丢失，后台任务仍会继续。')) return false
    storybookDirty.current = false
    return true
  }

  const showToast = (message: string, tone: ToastState['tone'] = 'info') => setToast({ message, tone })

  const reloadWorkspace = async () => {
    setStorageSource('loading')
    const { creations: loaded, source } = await loadCreations()
    setCreations(loaded)
    setStorageSource(source)
    showToast(source === 'host' ? '已连接本地服务，数据已同步' : '仍未连接到本地服务', source === 'host' ? 'success' : 'warning')
  }

  /** Silent refresh (no toast) — used after batch operations. */
  const refreshCreations = async () => {
    const { creations: loaded, source } = await loadCreations()
    setCreations(loaded)
    setStorageSource(source)
  }

  // Initial load from Host (with local fallback).
  useEffect(() => {
    let cancelled = false
    loadCreations().then(({ creations: loaded, source }) => {
      if (cancelled) return
      setCreations(loaded)
      setStorageSource(source)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Load home carousel config (Host asset ids → image URLs). Falls back to default hero.
  useEffect(() => {
    let cancelled = false
    getHomeCarousel()
      .then((config) => {
        if (cancelled) return
        const custom = config.assetIds.map((id) => assetUrl(id))
        // 轮播顺序：内置 base64 兜底图 → 默认远程轮播图（模板封面）→ 用户自定义上传图。
        // includeDefault 为 false 时跳过「内置 + 远程」整套默认图；若因此为空，仍回退兜底图。
        const defaults = [HERO_BG, ...DEFAULT_REMOTE_CAROUSEL]
        const images = config.includeDefault || custom.length === 0
          ? [...defaults, ...custom]
          : custom
        setCarouselImages(images)
        setCarouselIntervalMs(config.intervalMs)
      })
      .catch(() => {
        // 未连接 Host 时保留默认图，不做处理。
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Load real templates for the home "模板中心" section (from Host, sorted as in template center).
  useEffect(() => {
    let cancelled = false
    listTemplates()
      .then((rows) => {
        if (cancelled) return
        setHomeTemplates(rows)
      })
      .catch(() => {
        // 未连接 Host 时首页模板区域显示空态，不做处理。
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 3600)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    mainRef.current?.focus({ preventScroll: true })
  }, [activePage, studio])

  const navigate = async (page: PageId) => {
    if (!(await canLeaveStudio())) return false
    if (page === 'storybook') {
      setStorybookVisit(n => n + 1)
      setActivePage('storybook')
      setStudio('storybook')
      setStorybookTarget(null)
      setSelectedCreation(null)
      setMobileOpen(false)
      return true
    }
    if (page === 'comic') {
      setActivePage('comic')
      setStudio('comic')
      setComicTargetProjectId(null)
      setSelectedCreation(null)
      setMobileOpen(false)
      return true
    }
    if (page === 'graphic') {
      // 公众号创作是独立工作台，直接打开 graphic studio。
      setActivePage('create')
      setStudio('graphic')
      setSelectedCreation(null)
      setMobileOpen(false)
      return true
    }
    setActivePage(page)
    setStudio(null)
    setSelectedCreation(null)
    setMobileOpen(false)
    return true
  }

  const openStudio = async (id: StudioId) => {
    if (!(await canLeaveStudio())) return false
    setStorybookTarget(null)
    if (id === 'storybook') setStorybookVisit(n => n + 1)
    if (id === 'comic') setComicTargetProjectId(null)
    setActivePage(id === 'storybook' ? 'storybook' : id === 'comic' ? 'comic' : 'create')
    setStudio(id)
    setSelectedCreation(null)
    setStudioResumeTask(null)
    setTemplateResumeTask(null)
    setStudioInitialPrompt(null)
    setMobileOpen(false)
    return true
  }

  const openCreation = async (creation: CreationRecord) => {
    if (!(await canLeaveStudio())) return false
    setActivePage('create')
    setStudio(creation.studio)
    setSelectedCreation(creation)
    setStudioResumeTask(null)
    setTemplateResumeTask(null)
    setStudioInitialPrompt(null)
    setMobileOpen(false)
    return true
  }

  /** Resume a generation task: re-fill the matching studio form and open it. */
  const resumeTask = async (task: TaskRecord) => {
    if (!(await canLeaveStudio())) return
    const destination = resolveTaskResume(task)
    if (destination.kind === 'storybook') {
      setStorybookTarget({ bookId: destination.bookId, pageId: destination.pageId, key: task.id })
      setSelectedCreation(null)
      setStudioResumeTask(null)
      setTemplateResumeTask(null)
      setStudio('storybook')
      setActivePage('storybook')
      setMobileOpen(false)
      showToast('正在打开任务所属童话书与页面', 'info')
      return
    }
    if (destination.kind === 'comic') {
      setComicTargetProjectId(destination.projectId)
      setSelectedCreation(null)
      setStudioResumeTask(null)
      setTemplateResumeTask(null)
      setStudio('comic')
      setActivePage('comic')
      setMobileOpen(false)
      showToast('已回到手绘漫画作品', 'info')
      return
    }
    const resumeState = storedTaskOrigin(task)?.state ?? {}
    if (destination.kind === 'template') {
      setSelectedCreation(null)
      setStudio(null)
      setStudioResumeTask(null)
      setTemplateResumeTask(task)
      setActivePage('templates')
      setMobileOpen(false)
      showToast('已回到原模板，可继续创作', 'success')
      return
    }
    if (destination.kind === 'graphic') {
      setSelectedCreation(null)
      setActivePage('create')
      setStudio('graphic')
      setStudioResumeTask(task)
      setMobileOpen(false)
      showToast('已回到公众号创作工作台', 'success')
      return
    }
    const studio = destination.studio
    saveStudioDraft(studio, {
      title: String(resumeState.title ?? ''),
      topic: String(resumeState.topic ?? task.input.topic ?? task.input.prompt ?? ''),
      content: String(resumeState.content ?? task.result.text ?? ''),
      style: String(resumeState.style ?? task.input.style ?? 'cinematic'),
      requirement: String(resumeState.requirement ?? task.input.requirement ?? ''),
      tags: Array.isArray(resumeState.tags) ? resumeState.tags.filter((item): item is string => typeof item === 'string') : [],
    })
    setSelectedCreation(null)
    setTemplateResumeTask(null)
    setStudioResumeTask(task)
    setStudioInitialPrompt(null)
    setActivePage('create')
    setStudio(studio)
    setMobileOpen(false)
    showToast('已回到原创作工作台，可继续修改', 'success')
  }

  /** 提示词库「去图像工作台创作」：带提示词预设打开图像工作台。 */
  const usePrompt = async (preset: PromptPreset) => {
    if (!(await canLeaveStudio())) return
    setSelectedCreation(null)
    setTemplateResumeTask(null)
    setStudioResumeTask(null)
    setStudioInitialPrompt(preset.text)
    setActivePage('create')
    setStudio('image')
    setMobileOpen(false)
    showToast('提示词已带入图像工作台，可继续调整后生成', 'success')
  }

  const saveCreation = async (draft: CreationDraft): Promise<CreationRecord | null> => {
    try {
      const { record, source } = await persistCreation(draft)
      setCreations((current) => [record, ...current.filter((item) => item.id !== record.id)])
      setSelectedCreation(record)
      setStorageSource(source)
      showToast(draft.status === 'queued' ? '草稿已保存到待发布列表' : '草稿已保存', 'success')
      return record
    } catch (cause) {
      showToast(cause instanceof Error ? cause.message : '保存失败', 'warning')
      return null
    }
  }

  const setCreationStatus = async (id: string, status: CreationStatus) => {
    const { record } = await setStatus(id, status)
    if (record) {
      setCreations((current) => current.map((item) => (item.id === id ? record : item)))
    }
    showToast(status === 'archived' ? '内容已归档' : status === 'queued' ? '已加入待发布列表' : '内容已恢复为草稿', 'success')
  }

  const deleteCreation = async (id: string) => {
    const target = creations.find((item) => item.id === id)
    if (!target || !window.confirm(`确定永久删除“${target.title}”吗？此操作无法撤销。`)) return
    await removeCreation(id)
    setCreations((current) => current.filter((item) => item.id !== id))
    if (selectedCreation?.id === id) {
      setSelectedCreation(null)
      setStudio(null)
    }
    showToast('创作记录已删除', 'success')
  }

  const shuffleInspiration = () => {
    setInspirationIndex((current) => (current + 1) % inspirations.length)
    showToast('已换一条创作灵感', 'success')
  }

  const search = async (query: string) => {
    const normalized = query.trim().toLowerCase()
    if (!normalized) {
      showToast('请输入搜索关键词', 'warning')
      return
    }
    const action = quickActions.find((item) => `${item.title}${item.description}${item.category}`.toLowerCase().includes(normalized))
    const template = homeTemplates.find((item) => `${item.name}${item.description}${item.category}`.toLowerCase().includes(normalized))
    const creation = creations.find((item) => `${item.title}${item.topic}${item.content}`.toLowerCase().includes(normalized))
    if (creation) {
      if (!(await openCreation(creation))) return
      showToast(`已打开创作：${creation.title}`, 'success')
    } else if (action) {
      if (!(await openStudio(action.id))) return
      showToast(`已找到：${action.title}`, 'success')
    } else if (template) {
      if (!(await navigate('templates'))) return
      showToast(`已找到模板：${template.name}`, 'success')
    } else {
      showToast('暂未找到匹配内容', 'warning')
    }
  }

  const goBack = async () => {
    if (!(await canLeaveStudio())) return
    if (studio === 'storybook' || studio === 'comic') {
      setStudio(null)
      setStorybookTarget(null)
      setComicTargetProjectId(null)
      setActivePage('home')
      return
    }
    if (studio) {
      setStudio(null)
      setSelectedCreation(null)
      setStudioResumeTask(null)
    }
    else navigate('home')
  }

  const changeTheme = (next: string) => {
    setTheme(next)
    try {
      window.localStorage.setItem('paipiange.theme', next)
    } catch {
      // ignore storage errors
    }
  }

  return (
    <div className="pa-root" data-theme={theme}>
      <a className="pa-skip-link" href="#pa-main-content">跳到主要内容</a>
      <Sidebar activePage={studio === 'graphic' ? 'graphic' : activePage} collapsed={collapsed} mobileOpen={mobileOpen} recentCreations={creations.filter((item) => item.status !== 'archived')} onNavigate={navigate} onOpenCreation={openCreation} onCollapse={() => setCollapsed((value) => !value)} onCloseMobile={() => setMobileOpen(false)} />
      <div className="pa-main-shell">
        <Topbar activePage={activePage} studio={studio} onBack={goBack} onHome={() => navigate('home')} onOpenMobile={() => setMobileOpen(true)} onSearch={search} onToast={showToast} />
        {storageSource === 'local' && studio !== 'storybook' && (
          <div className="pa-offline-banner" role="status" aria-live="polite">
            <CloudArrowUp aria-hidden="true" size={17} />
            <span>本地服务未连接，当前为离线模式：草稿保存在浏览器本地，恢复连接后将自动合并。</span>
            <button type="button" className="pa-offline-banner__retry" onClick={() => void reloadWorkspace()}>重试连接</button>
          </div>
        )}
        <main id="pa-main-content" className="pa-content" ref={mainRef} tabIndex={-1}>
          <ErrorBoundary resetKey={`${activePage}:${studio ?? ''}`}>
            <Suspense fallback={<div className="pa-page" role="status" aria-live="polite">正在加载工作台…</div>}>
            {activePage === 'home' && !studio && <HomePage inspirationIndex={inspirationIndex} activeCategory={activeCategory} creations={creations} carouselImages={carouselImages} carouselIntervalMs={carouselIntervalMs} homeTemplates={homeTemplates} onCategory={setActiveCategory} onShuffle={shuffleInspiration} onOpenStudio={openStudio} onOpenCreation={openCreation} onNavigate={navigate} onToast={showToast} />}
            {activePage === 'create' && !studio && <CreateHub onOpenStudio={openStudio} />}
            {studio === 'graphic' && <GraphicStudioPage leaveRef={graphicLeave} onBack={goBack} onToast={showToast} onOpenSettings={() => navigate('settings')} />}
            {studio === 'storybook' && <StorybookPage key={`${storybookTarget?.key ?? 'library'}:${storybookVisit}`} target={storybookTarget} onOpenSettings={() => navigate('settings')} onDirtyChange={markStorybookDirty} />}
            {studio === 'comic' && <ComicStudioPage targetProjectId={comicTargetProjectId} onOpenSettings={() => navigate('settings')} onToast={showToast} />}
            {studio && studio !== 'graphic' && studio !== 'storybook' && studio !== 'comic' && <StudioPage studio={studio} initialCreation={selectedCreation} resumeTask={studioResumeTask} initialPrompt={studioInitialPrompt ?? undefined} onResumeConsumed={() => setStudioResumeTask(null)} onBack={() => { setStudio(null); setSelectedCreation(null); setStudioResumeTask(null); setStudioInitialPrompt(null) }} onSave={saveCreation} onToast={showToast} onOpenSettings={() => navigate('settings')} />}
            {activePage !== 'home' && activePage !== 'create' && activePage !== 'storybook' && activePage !== 'comic' && !studio && <WorkspacePage page={activePage} creations={creations} storageSource={storageSource} onNavigate={navigate} onOpenStudio={openStudio} onOpenCreation={openCreation} onStatus={setCreationStatus} onDelete={deleteCreation} onToast={showToast} onRefresh={refreshCreations} theme={theme} onThemeChange={changeTheme} onResumeTask={resumeTask} templateResumeTask={templateResumeTask} onTemplateResumeConsumed={() => setTemplateResumeTask(null)} onTemplatesChanged={setHomeTemplates} onUsePrompt={usePrompt} />}
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
      {toast && <div className="pa-toast" data-tone={toast.tone} role="status" aria-live="polite"><CheckCircle aria-hidden="true" size={20} weight="fill" /><span>{toast.message}</span><button type="button" aria-label="关闭提示" onClick={() => setToast(null)}><X aria-hidden="true" size={16} /></button></div>}
    </div>
  )
}
