import { ClockCounterClockwise, ArrowClockwise, TextAa, ImageSquare, VideoCamera, SpeakerHigh, CheckCircle, XCircle, CaretRight, Eye, ArrowSquareOut, MagnifyingGlass, Queue } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import { cancelTask, getTask, listTasks, pauseTask, resumeTask, setTaskPriority, assetUrl, type TaskKind, type TaskRecord, type TaskStatus } from './hostClient'
import { Lightbox, absoluteAssetUrl } from './Lightbox'
import { storedTaskOrigin } from './taskResume'

type Toast = (message: string, tone?: 'info' | 'success' | 'warning') => void

const KIND_LABEL: Record<TaskKind, string> = { text: '文字', image: '图片', video: '视频', audio: '语音', comic: '漫画' }
const STATUS_LABEL: Record<TaskStatus, string> = { queued: '排队中', running: '进行中', paused: '已暂停', success: '成功', failed: '失败', cancelled: '已取消' }

function formatTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(date)
}

function formatElapsedMs(value: number): string {
  const totalSeconds = Math.max(0, Math.floor(value / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? `${minutes}分${String(seconds).padStart(2, '0')}秒` : `${seconds}秒`
}

function taskElapsed(task: TaskRecord): string | null {
  const recorded = Number(task.result.elapsedMs)
  if (Number.isFinite(recorded) && recorded >= 0) return formatElapsedMs(recorded)
  if (!task.startedAt || !task.finishedAt) return null
  const elapsed = new Date(task.finishedAt).getTime() - new Date(task.startedAt).getTime()
  return Number.isFinite(elapsed) && elapsed >= 0 ? formatElapsedMs(elapsed) : null
}

function taskProgress(task: TaskRecord): { completed: number; total: number; paused: boolean } | null {
  const progress = task.result.progress
  if (!progress || typeof progress !== 'object' || Array.isArray(progress)) return null
  const value = progress as Record<string, unknown>
  const completed = Math.max(0, Math.round(Number(value.completed) || 0))
  const total = Math.max(1, Math.round(Number(value.total) || 1))
  return { completed, total, paused: value.paused === true }
}

/** 一段用于展示的 JSON，缩进 2 空格、截断超长字符串。 */
function prettyJson(value: unknown): string {
  if (value === undefined || value === null) return '（空）'
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/**
 * 生成记录页：展示每一次生成（文字/图片，成功/失败）的请求参数与返回日志，
 * 支持查看详情，以及一键回填到创作画布继续修改。
 */
export function GenerationLogPage({ onResume, onToast }: { onResume: (task: TaskRecord) => void; onToast: Toast }) {
  const [tasks, setTasks] = useState<TaskRecord[]>([])
  const [loaded, setLoaded] = useState(false)
  const [kindFilter, setKindFilter] = useState<'all' | TaskKind>('all')
  const [statusFilter, setStatusFilter] = useState<'all' | TaskStatus>('all')
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [detail, setDetail] = useState<TaskRecord | null>(null)
  const [lightbox, setLightbox] = useState<{ ids: string[]; index: number } | null>(null)
  const [queueStats, setQueueStats] = useState<{ queued: number; running: number; paused: number }>({ queued: 0, running: 0, paused: 0 })
  const [runningTasks, setRunningTasks] = useState<TaskRecord[]>([])

  const PAGE_SIZE = 50

  // Debounce the search box so we don't hit the backend on every keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])

  const load = async (reset: boolean, silent = false) => {
    const nextOffset = reset ? 0 : offset
    if (reset && !silent) setLoaded(false)
    else setLoadingMore(true)
    try {
      const list = await listTasks({
        kind: kindFilter === 'all' ? undefined : kindFilter,
        status: statusFilter === 'all' ? undefined : statusFilter,
        query: debouncedQuery || undefined,
        limit: PAGE_SIZE,
        offset: nextOffset,
      })
      setTasks((current) => (reset ? list : [...current, ...list]))
      setOffset(nextOffset + list.length)
      setHasMore(list.length === PAGE_SIZE)
    } catch {
      onToast('无法读取生成记录，本地服务未连接', 'warning')
    } finally {
      setLoaded(true)
      setLoadingMore(false)
    }
  }

  useEffect(() => {
    void load(true)
  }, [kindFilter, statusFilter, debouncedQuery])

  const hasRunningTasks = tasks.some((task) => task.status === 'queued' || task.status === 'running')

  // 独立拉取活跃任务（排队/进行中/暂停）用于顶部队列概览，不随列表筛选变化。
  const loadQueueStats = async () => {
    try {
      const active = await listTasks({ limit: 200 })
      const queued = active.filter((t) => t.status === 'queued').length
      const running = active.filter((t) => t.status === 'running').length
      const paused = active.filter((t) => t.status === 'paused').length
      setQueueStats({ queued, running, paused })
      setRunningTasks(active.filter((t) => t.status === 'running').slice(0, 3))
    } catch {
      // 未连接 Host 时概览保持空态，不打断主列表。
    }
  }

  useEffect(() => {
    void loadQueueStats()
  }, [])

  useEffect(() => {
    if (!hasRunningTasks) return
    const timer = window.setInterval(() => { void load(true, true); void loadQueueStats() }, 2000)
    return () => window.clearInterval(timer)
  }, [hasRunningTasks, kindFilter, statusFilter, debouncedQuery])

  const loadMore = () => {
    if (loadingMore || !hasMore) return
    void load(false)
  }

  const openDetail = async (task: TaskRecord) => {
    try {
      setDetail(await getTask(task.id))
    } catch {
      setDetail(task)
    }
  }

  const cancelRunningTask = async (task: TaskRecord) => {
    try {
      const cancelled = await cancelTask({ id: task.id })
      setTasks((current) => current.map((item) => item.id === cancelled.id ? cancelled : item))
      setDetail((current) => current?.id === cancelled.id ? cancelled : current)
      onToast('任务已取消；已经生成的部分结果会保留', 'info')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '取消任务失败', 'warning')
    }
  }

  const replaceTask = (next: TaskRecord) => {
    setTasks((current) => current.map((item) => item.id === next.id ? next : item))
    setDetail((current) => current?.id === next.id ? next : current)
  }

  const togglePausedTask = async (task: TaskRecord) => {
    try {
      const next = task.status === 'paused' ? await resumeTask(task.id) : await pauseTask(task.id)
      replaceTask(next)
      onToast(task.status === 'paused' ? '任务已继续' : '任务已暂停', 'info')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '任务状态更新失败', 'warning')
    }
  }

  const raisePriority = async (task: TaskRecord) => {
    try {
      const next = await setTaskPriority(task.id, Math.min(100, task.priority + 10))
      replaceTask(next)
      onToast(`优先级已调整为 ${next.priority}`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '优先级调整失败', 'warning')
    }
  }

  const summaryOf = (task: TaskRecord): string => {
    const origin = storedTaskOrigin(task)
    if (origin?.kind === 'storybook') return origin.label || '专属童话书任务'
    if (task.kind === 'comic' || origin?.kind === 'comic') {
      const title = typeof task.input.title === 'string' ? task.input.title : ''
      const count = task.input.pageCount ? ` · ${String(task.input.pageCount)}张` : ''
      return `手绘漫画${title ? ` · ${title}` : ''}${count}`
    }
    if (task.kind === 'audio') {
      const lang = task.input.language ? ` (${String(task.input.language)})` : ''
      const preview = typeof task.input.spokenText === 'string' ? task.input.spokenText.slice(0, 36) : ''
      return `语音试听${lang}${preview ? ` · ${preview}` : ''}`
    }
    if (task.kind === 'text') {
      return String(task.input.topic ?? task.input.studio ?? '')
    }
    if (task.kind === 'video') {
      return String(task.input.topic ?? '')
    }
    return String(task.input.prompt ?? '')
  }

  /** 从 input/result 提取请求参数摘要（图片：模型/尺寸/参考图数；文本：模型/风格；语音：本机/远程、语言、音频时长）。 */
  const paramSummary = (task: TaskRecord): string[] => {
    const out: string[] = []
    if (task.kind === 'image') {
      const w = task.input.width
      const h = task.input.height
      const size = task.input.size
      if (w && h) out.push(`${w}×${h}`)
      else if (size) out.push(`${size}×${size}`)
      const refCount = Number(task.input.referenceImageCount ?? 0)
      if (refCount > 0) out.push(`参考图 ${refCount}`)
      const count = Number(task.input.requestedCount ?? task.input.count ?? 0)
      if (count > 1) out.push(`${count} 张`)
      const model = task.input.model
      if (model) out.push(`模型 ${String(model)}`)
    } else if (task.kind === 'text') {
      if (task.input.style) out.push(String(task.input.style))
    } else if (task.kind === 'audio') {
      const origin = storedTaskOrigin(task)
      const audioMeta = (task.result.audio && typeof task.result.audio === 'object' ? task.result.audio : null) as Record<string, unknown> | null
      const lang = String(audioMeta?.language ?? origin?.state?.language ?? task.input.language ?? '')
      if (lang) out.push(lang)
      if (typeof audioMeta?.isLocal === 'boolean') out.push(audioMeta.isLocal ? '本机 TTS' : '远程 TTS')
      const durationMs = Number(audioMeta?.durationMs ?? 0)
      if (Number.isFinite(durationMs) && durationMs > 0) out.push(`音频 ${(durationMs / 1000).toFixed(1)}秒`)
      const bytes = Number(audioMeta?.bytes ?? 0)
      if (Number.isFinite(bytes) && bytes > 0) out.push(`${(bytes / 1024).toFixed(0)} KB`)
    }
    return out
  }

  /** 从成功任务的 result 中提取文字正文。 */
  const resultText = (task: TaskRecord): string | null => {
    const result = task.result as { text?: unknown }
    return typeof result?.text === 'string' ? result.text : null
  }

  /** 从成功图片任务的 result 中提取图片 asset id 列表。 */
  const resultImageIds = (task: TaskRecord): string[] => {
    const result = task.result as { images?: Array<{ id?: unknown }> }
    if (!Array.isArray(result?.images)) return []
    return result.images.map((img) => img?.id).filter((id): id is string => typeof id === 'string')
  }

  /** 从成功视频任务的 result 中提取视频 asset id。 */
  const resultVideoId = (task: TaskRecord): string | null => {
    const result = task.result as { assetId?: unknown }
    return typeof result?.assetId === 'string' ? result.assetId : null
  }

  /** 请求参数里的参考图 asset id 列表（后端把 data URL 转存成了 asset）。 */
  const referenceImageIds = (task: TaskRecord): string[] => {
    if (storedTaskOrigin(task)?.kind === 'storybook') return []
    const refs = task.input.referenceImages
    if (!Array.isArray(refs)) return []
    return refs.filter((id): id is string => typeof id === 'string')
  }

  /**
   * 把请求参数 input 拆成「可读字段」列表：跳过 referenceImages（单独渲染成图）
   * 和空值字段；超长字符串（如 prompt）截断展示，避免撑爆弹窗。
   */
  const inputFields = (task: TaskRecord): Array<{ key: string; value: string }> => {
    const origin = storedTaskOrigin(task)
    if (origin?.kind === 'storybook') {
      const fields: Array<{ key: string; value: string }> = [
        { key: '作品 ID', value: origin.id },
        { key: '操作', value: String(origin.state.operation ?? '童话书任务') },
      ]
      if (origin.state.language) fields.push({ key: '语言', value: String(origin.state.language) })
      if (origin.state.voiceKey) fields.push({ key: '音色', value: String(origin.state.voiceKey) })
      return fields
    }
    const skip = new Set(['referenceImages'])
    const out: Array<{ key: string; value: string }> = []
    for (const [key, raw] of Object.entries(task.input)) {
      if (skip.has(key)) continue
      if (raw === undefined || raw === null || raw === '') continue
      if (typeof raw === 'object') {
        out.push({ key, value: prettyJson(raw) })
        continue
      }
      let text = String(raw)
      if (text.length > 600) text = `${text.slice(0, 600)}…（共 ${text.length} 字）`
      out.push({ key, value: text })
    }
    return out
  }

  return (
    <div className="pa-page">
      <div className="pa-page-intro">
        <div>
          <span className="pa-overline">PAIPIANGE WORKSPACE</span>
          <h1>生成记录</h1>
          <p>每一次生成（无论成功或失败）都会留下记录，可查看请求参数与返回日志，并一键继续修改。</p>
        </div>
        <button type="button" className="pa-secondary-button" onClick={() => load(true)}><ArrowClockwise aria-hidden="true" size={16} />刷新</button>
      </div>

      <div className="pa-record-toolbar">
        <label className="pa-record-search"><MagnifyingGlass aria-hidden="true" size={17} /><span className="pa-visually-hidden">搜索生成记录</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索提示词、结果或错误信息" /></label>
        <div className="pa-segmented" aria-label="类型筛选">
          <button type="button" data-active={kindFilter === 'all'} onClick={() => setKindFilter('all')}>全部</button>
          <button type="button" data-active={kindFilter === 'text'} onClick={() => setKindFilter('text')}>文字</button>
          <button type="button" data-active={kindFilter === 'image'} onClick={() => setKindFilter('image')}>图片</button>
          <button type="button" data-active={kindFilter === 'video'} onClick={() => setKindFilter('video')}>视频</button>
          <button type="button" data-active={kindFilter === 'audio'} onClick={() => setKindFilter('audio')}>语音</button>
          <button type="button" data-active={kindFilter === 'comic'} onClick={() => setKindFilter('comic')}>漫画</button>
        </div>
        <div className="pa-segmented" aria-label="状态筛选">
          <button type="button" data-active={statusFilter === 'all'} onClick={() => setStatusFilter('all')}>全部状态</button>
          <button type="button" data-active={statusFilter === 'success'} onClick={() => setStatusFilter('success')}>成功</button>
          <button type="button" data-active={statusFilter === 'queued'} onClick={() => setStatusFilter('queued')}>排队中</button>
          <button type="button" data-active={statusFilter === 'running'} onClick={() => setStatusFilter('running')}>进行中</button>
          <button type="button" data-active={statusFilter === 'paused'} onClick={() => setStatusFilter('paused')}>已暂停</button>
          <button type="button" data-active={statusFilter === 'failed'} onClick={() => setStatusFilter('failed')}>失败</button>
          <button type="button" data-active={statusFilter === 'cancelled'} onClick={() => setStatusFilter('cancelled')}>已取消</button>
        </div>
      </div>

      {(queueStats.queued > 0 || queueStats.running > 0 || queueStats.paused > 0) && (
        <section className="pa-queue-overview" aria-label="任务队列概览">
          <div className="pa-queue-overview__head">
            <span className="pa-queue-overview__title"><Queue aria-hidden="true" size={16} />任务队列</span>
            <button type="button" className="pa-link-button" onClick={() => void loadQueueStats()}>刷新</button>
          </div>
          <div className="pa-queue-overview__stats">
            <div className="pa-queue-overview__stat" data-status="running"><strong>{queueStats.running}</strong><span>进行中</span></div>
            <div className="pa-queue-overview__stat" data-status="queued"><strong>{queueStats.queued}</strong><span>排队中</span></div>
            <div className="pa-queue-overview__stat" data-status="paused"><strong>{queueStats.paused}</strong><span>已暂停</span></div>
          </div>
          {runningTasks.length > 0 && (
            <div className="pa-queue-overview__running">
              {runningTasks.map((task) => (
                <div key={task.id} className="pa-queue-overview__item">
                  <span className="pa-status-badge" data-status="running">进行中</span>
                  <span className="pa-queue-overview__item-kind">{KIND_LABEL[task.kind]}</span>
                  <span className="pa-queue-overview__item-summary">{summaryOf(task)}</span>
                  {task.attempt > 1 && <span className="pa-queue-overview__item-meta">第 {task.attempt} 次执行</span>}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {!loaded ? (
        <section className="pa-panel pa-large-empty"><div className="pa-large-empty__icon"><ClockCounterClockwise aria-hidden="true" size={27} weight="duotone" /></div><h2>正在加载…</h2></section>
      ) : tasks.length === 0 ? (
        <section className="pa-panel pa-large-empty"><div className="pa-large-empty__icon"><ClockCounterClockwise aria-hidden="true" size={27} weight="duotone" /></div><h2>{query ? '没有匹配的生成记录' : '暂无生成记录'}</h2><p>去「AI 创作」生成文字或图片后，这里会记录每次请求与结果。</p></section>
      ) : (
        <>
        <ul className="pa-task-list">
          {tasks.map((task) => {
            const KindIcon = task.kind === 'text' ? TextAa : task.kind === 'image' ? ImageSquare : task.kind === 'audio' ? SpeakerHigh : VideoCamera
            return (
              <li key={task.id} className="pa-task-row">
                <div className="pa-task-row__icon"><KindIcon aria-hidden="true" size={20} /></div>
                <div className="pa-task-row__body">
                  <div className="pa-task-row__title">
                    <span className="pa-status-badge" data-status={task.status}>{STATUS_LABEL[task.status]}</span>
                    <span className="pa-task-row__kind">{KIND_LABEL[task.kind]}</span>
                    <span className="pa-task-row__summary">{summaryOf(task)}</span>
                  </div>
                  <div className="pa-task-row__meta">
                    <span>{formatTime(task.createdAt)}</span>
                    {taskElapsed(task) && <span>用时 {taskElapsed(task)}</span>}
                    {task.modelId && <span>{task.modelId}</span>}
                    {task.priority !== 0 && <span>优先级 {task.priority}</span>}
                    {task.maxAttempts > 1 && <span>执行 {task.attempt} 次 · 自动重试 {task.retryCount}/{task.maxAttempts - 1}</span>}
                    {taskProgress(task) && <span>{taskProgress(task)!.paused ? '已暂停' : '进度'} {taskProgress(task)!.completed}/{taskProgress(task)!.total}</span>}
                    {paramSummary(task).map((s) => <span key={s} className="pa-task-row__param">{s}</span>)}
                    {(task.status === 'failed' || task.status === 'cancelled') && task.errorMessage && <span className="pa-task-row__error">{task.errorMessage}</span>}
                  </div>
                </div>
                <div className="pa-task-row__actions">
                  <button type="button" className="pa-icon-button" title="查看详情" onClick={() => openDetail(task)}><Eye aria-hidden="true" size={17} /></button>
                  {task.status === 'queued' || task.status === 'running' || task.status === 'paused' ? (
                    <>
                      {task.status !== 'running' && <button type="button" className="pa-secondary-button" onClick={() => void raisePriority(task)}>提高优先级</button>}
                      <button type="button" className="pa-secondary-button" onClick={() => void togglePausedTask(task)}>{task.status === 'paused' ? '继续任务' : '暂停任务'}</button>
                      <button type="button" className="pa-secondary-button" onClick={() => void cancelRunningTask(task)}><XCircle aria-hidden="true" size={14} />取消任务</button>
                    </>
                  ) : (
                    <button type="button" className="pa-secondary-button" onClick={() => onResume(task)}><ArrowClockwise aria-hidden="true" size={14} />{task.status === 'success' ? '继续修改' : '回到原处重试'}</button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
        {hasMore && (
          <div className="pa-load-more">
            <button type="button" className="pa-secondary-button" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? '加载中…' : `加载更多（已显示 ${tasks.length} 条）`}
            </button>
          </div>
        )}
        </>
      )}

      {detail && (
        <div className="pa-modal-backdrop" onClick={() => setDetail(null)}>
          <div className="pa-modal" onClick={(event) => event.stopPropagation()}>
            <div className="pa-modal__head">
              <h3>生成详情</h3>
              <button type="button" className="pa-icon-button" onClick={() => setDetail(null)} aria-label="关闭">✕</button>
            </div>
            <div className="pa-modal__body">
              <div className="pa-task-detail__meta">
                <span className="pa-status-badge" data-status={detail.status}>{STATUS_LABEL[detail.status]}</span>
                <span>{KIND_LABEL[detail.kind]}</span>
                <span>{formatTime(detail.createdAt)}</span>
                {taskElapsed(detail) && <span>总用时：{taskElapsed(detail)}</span>}
                {taskProgress(detail) && <span>{taskProgress(detail)!.paused ? '已暂停' : '生成进度'}：{taskProgress(detail)!.completed}/{taskProgress(detail)!.total}</span>}
                {detail.modelId && <span>模型：{detail.modelId}</span>}
              </div>

              <section className="pa-task-detail__section">
                <h4>请求参数</h4>
                {referenceImageIds(detail).length > 0 && (
                  <div className="pa-task-detail__refs">
                    <span className="pa-task-detail__refs-label">参考图（{referenceImageIds(detail).length}）</span>
                    <div className="pa-task-detail__refs-grid">
                      {referenceImageIds(detail).map((id, idx) => (
                        <figure key={id} className="pa-task-detail__ref">
                          <button
                            type="button"
                            className="pa-task-detail__ref-btn"
                            onClick={() => setLightbox({ ids: referenceImageIds(detail), index: idx })}
                            title="点击查看大图"
                          >
                            <img src={assetUrl(id)} alt={`参考图 ${idx + 1}`} loading="lazy" />
                          </button>
                        </figure>
                      ))}
                    </div>
                  </div>
                )}
                <dl className="pa-task-detail__params">
                  {inputFields(detail).map((field) => (
                    <div key={field.key} className="pa-task-detail__param">
                      <dt>{field.key}</dt>
                      <dd>{field.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>

              {(detail.status === 'failed' || detail.status === 'cancelled') && (
                <section className="pa-task-detail__section">
                  <h4>{detail.status === 'cancelled' ? '取消信息' : '错误信息'}</h4>
                  <div className="pa-task-detail__error">
                    {detail.errorCode && <span className="pa-task-detail__error-code">{detail.errorCode}</span>}
                    <p>{detail.errorMessage ?? '（无详细信息）'}</p>
                  </div>
                </section>
              )}

              {detail.kind === 'audio' ? (
                <section className="pa-task-detail__section">
                  <h4>语音合成日志</h4>
                  {(() => {
                    const audioMeta = (detail.result.audio && typeof detail.result.audio === 'object' ? detail.result.audio : null) as Record<string, unknown> | null
                    const spoken = String(audioMeta?.spokenText ?? detail.input.spokenText ?? '')
                    return (
                      <>
                        <dl className="pa-task-detail__params">
                          {audioMeta?.voiceKey ? <div className="pa-task-detail__param"><dt>音色指纹</dt><dd>{String(audioMeta.voiceKey)}</dd></div> : null}
                          {typeof audioMeta?.isLocal === 'boolean' ? <div className="pa-task-detail__param"><dt>执行方式</dt><dd>{audioMeta.isLocal ? '本机离线 / 串行 1 并发' : '远程网络服务'}</dd></div> : null}
                          {Number(audioMeta?.durationMs) > 0 ? <div className="pa-task-detail__param"><dt>音频时长</dt><dd>{(Number(audioMeta?.durationMs) / 1000).toFixed(2)} 秒</dd></div> : null}
                          {Number(audioMeta?.bytes) > 0 ? <div className="pa-task-detail__param"><dt>文件体积</dt><dd>{(Number(audioMeta?.bytes) / 1024).toFixed(1)} KB（{String(audioMeta?.mimeType ?? 'audio')}）</dd></div> : null}
                        </dl>
                        {spoken && (
                          <div style={{ marginTop: 8 }}>
                            <dt style={{ fontSize: 12, opacity: 0.75, marginBottom: 4 }}>实际送入 TTS 的朗读文本</dt>
                            <pre>{spoken}</pre>
                          </div>
                        )}
                        {storedTaskOrigin(detail)?.kind === 'storybook' && (
                          <button type="button" className="pa-secondary-button" style={{ marginTop: 8 }} onClick={() => { const task = detail; setDetail(null); onResume(task) }}>
                            打开所属童话书
                          </button>
                        )}
                      </>
                    )
                  })()}
                </section>
              ) : storedTaskOrigin(detail)?.kind === 'storybook' ? (
                <section className="pa-task-detail__section"><h4>童话书私有结果</h4><p>照片、角色图与插画仅在所属作品内读取，不通过通用素材链接展示。</p><button type="button" className="pa-secondary-button" onClick={() => { const task = detail; setDetail(null); onResume(task) }}>打开童话书继续编辑</button></section>
              ) : detail.kind === 'image' && resultImageIds(detail).length > 0 ? (
                <section className="pa-task-detail__section">
                  <h4>返回图片（{resultImageIds(detail).length}）</h4>
                  <div className="pa-task-detail__images">
                    {resultImageIds(detail).map((id, idx) => (
                      <figure key={id} className="pa-task-detail__image">
                        <button type="button" className="pa-task-detail__image-btn" onClick={() => setLightbox({ ids: resultImageIds(detail), index: idx })} title="点击查看大图">
                          <img src={assetUrl(id)} alt={`生成图 ${idx + 1}`} loading="lazy" />
                        </button>
                        <figcaption>
                          <button type="button" className="pa-link-button" onClick={() => setLightbox({ ids: resultImageIds(detail), index: idx })}>查看大图</button>
                          <a className="pa-link-button" href={absoluteAssetUrl(id)} target="_blank" rel="noreferrer"><ArrowSquareOut aria-hidden="true" size={13} />浏览器打开</a>
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                </section>
              ) : (detail.status === 'failed' || detail.status === 'cancelled') ? null : detail.kind === 'text' && resultText(detail) !== null ? (
                <section className="pa-task-detail__section">
                  <h4>返回文字</h4>
                  <pre>{resultText(detail)}</pre>
                </section>
              ) : detail.kind === 'video' && resultVideoId(detail) ? (
                <section className="pa-task-detail__section">
                  <h4>生成视频</h4>
                  <video controls src={assetUrl(resultVideoId(detail)!)} style={{ width: '100%', borderRadius: 10, background: '#000' }} />
                  <div style={{ marginTop: 8 }}>
                    <a className="pa-link-button" href={absoluteAssetUrl(resultVideoId(detail)!)} target="_blank" rel="noreferrer"><ArrowSquareOut aria-hidden="true" size={13} />浏览器打开</a>
                  </div>
                </section>
              ) : (
                <section className="pa-task-detail__section">
                  <h4>返回结果（result）</h4>
                  <pre>{prettyJson(detail.result)}</pre>
                </section>
              )}
            </div>
            <div className="pa-modal__footer">
              {detail.status === 'running' ? (
                <button type="button" className="pa-secondary-button" onClick={() => void cancelRunningTask(detail)}>取消任务</button>
              ) : (
                <button type="button" className="pa-secondary-button" onClick={() => { const t = detail; setDetail(null); onResume(t) }}>{detail.status === 'success' ? '继续修改' : '回到原处重试'}</button>
              )}
              <button type="button" className="pa-secondary-button" onClick={() => setDetail(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {lightbox && <Lightbox assetIds={lightbox.ids} index={lightbox.index} onClose={() => setLightbox(null)} />}
    </div>
  )
}
