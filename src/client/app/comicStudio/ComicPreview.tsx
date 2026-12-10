import {
  ArrowClockwise,
  ArrowLeft,
  ArrowRight,
  Copy,
  DownloadSimple,
  Eye,
  FileZip,
  FloppyDisk,
  ImageSquare,
  PaperPlaneTilt,
  PencilSimple,
  Play,
  StopCircle,
  WarningCircle,
} from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import {
  assetUrl,
  cancelTask,
  comicExportDownloadUrl,
  exportComicProject,
  patchComicProject,
  regenerateComic,
  startComicRendering,
  syncComicToWechat,
} from '../hostClient'
import { Lightbox } from '../Lightbox'
import type { ComicPanelRecord, ComicProjectRecord, ComicStage, ComicToast } from './types'

const STAGE_STEPS: Array<{ key: ComicStage; label: string }> = [
  { key: 'analyzing', label: '分析素材' },
  { key: 'planning', label: '策划分镜' },
  { key: 'generating', label: '绘制画面' },
  { key: 'composing', label: '中文排版' },
  { key: 'completed', label: '完成' },
]

function stageIndex(stage: ComicStage): number {
  const idx = STAGE_STEPS.findIndex((s) => s.key === stage)
  if (idx >= 0) return idx
  if (stage === 'awaiting_confirm') return 1
  return -1
}

export function ComicPreview({
  project,
  onProjectChange,
  onEditPanel,
  onToast,
}: {
  project: ComicProjectRecord | null
  onProjectChange: (next: ComicProjectRecord) => void
  onEditPanel: (panel: ComicPanelRecord) => void
  onToast: ComicToast
}) {
  const [title, setTitle] = useState(project?.title ?? '')
  const [description, setDescription] = useState(project?.description ?? '')
  const [tagsText, setTagsText] = useState(project?.tags.join(' ') ?? '')
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<{ ids: string[]; index: number } | null>(null)

  useEffect(() => {
    setTitle(project?.title ?? '')
    setDescription(project?.description ?? '')
    setTagsText(project?.tags.join(' ') ?? '')
  }, [project?.id, project?.version])

  if (!project) {
    return (
      <section className="pa-comic__card" aria-label="生成结果">
        <div className="pa-comic__card-head">
          <h2><ImageSquare size={17} weight="duotone" aria-hidden="true" />生成结果</h2>
        </div>
        <div className="pa-comic__empty">
          <ImageSquare size={42} weight="duotone" aria-hidden="true" />
          <h3>把文字或图片放进左侧，点击「一键生成漫画」</h3>
          <p className="pa-comic__muted" style={{ maxWidth: 420, margin: 0 }}>
            支持纯文字、纯图片和图文混合输入；生成过程中每完成一张都可提前预览，所有中文旁白与对白都会在无字原图上清晰排版，随时可改字不重画。
          </p>
        </div>
      </section>
    )
  }

  const isRunning = project.status === 'queued' || project.status === 'running'
  const readyPanels = [...project.panels]
    .sort((a, b) => a.panelIndex - b.panelIndex)
    .filter((p) => p.composedAssetId || p.rawAssetId)
  const previewAssetIds = readyPanels.map((p) => (p.composedAssetId ?? p.rawAssetId)!)
  const curStageIdx = stageIndex(project.stage)

  const handleSaveCopy = async () => {
    setBusyAction('save-copy')
    try {
      const tags = tagsText
        .split(/[\s,，#]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const updated = await patchComicProject({
        id: project.id,
        version: project.version,
        title,
        description,
        tags,
      })
      onProjectChange(updated)
      onToast('标题与发布文案已保存', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '保存文案失败', 'warning')
    } finally {
      setBusyAction(null)
    }
  }

  const handleCopyCopywriting = async () => {
    const hash = tagsText
      .split(/[\s,，#]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => `#${s}`)
      .join(' ')
    const full = [title.trim(), description.trim(), hash].filter(Boolean).join('\n\n')
    try {
      await navigator.clipboard.writeText(full)
      onToast('已复制标题、正文与话题标签', 'success')
    } catch {
      onToast('复制失败，请手动全选复制', 'warning')
    }
  }

  const handleCancel = async () => {
    if (!project.taskId) return
    setBusyAction('cancel')
    try {
      await cancelTask({ id: project.taskId })
      onToast('已发出停止指令（正在安全边界停止，已完成的分镜会保留）', 'info')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '取消失败', 'warning')
    } finally {
      setBusyAction(null)
    }
  }

  const handleConfirmStoryboard = async () => {
    setBusyAction('confirm')
    try {
      const res = await startComicRendering(project.id)
      onProjectChange(res.project)
      onToast('分镜已确认，开始绘制漫画！', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '启动绘制失败', 'warning')
    } finally {
      setBusyAction(null)
    }
  }

  const handleRegenAll = async () => {
    setBusyAction('regen-all')
    try {
      const res = await regenerateComic({ projectId: project.id, scope: 'all' })
      onProjectChange(res.project)
      onToast('已提交整组重新绘制（旧版本均已留档）', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '重绘提交失败', 'warning')
    } finally {
      setBusyAction(null)
    }
  }

  const handleExport = async (format: 'zip' | 'long-image' | 'grid-4' | 'xhs-pack') => {
    setBusyAction(`export-${format}`)
    try {
      const res = await exportComicProject({ projectId: project.id, format })
      const a = document.createElement('a')
      a.href = comicExportDownloadUrl(res.relativePath)
      a.download = res.fileName
      a.click()
      onToast(`已导出 ${res.fileName}`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '导出失败', 'warning')
    } finally {
      setBusyAction(null)
    }
  }

  const handleDownloadAllSingles = () => {
    readyPanels.forEach((p, idx) => {
      const id = p.composedAssetId ?? p.rawAssetId
      if (!id) return
      window.setTimeout(() => {
        const a = document.createElement('a')
        a.href = assetUrl(id)
        a.download = `${(project.title || 'comic').slice(0, 24)}-${String(p.panelIndex).padStart(2, '0')}.png`
        a.click()
      }, idx * 180)
    })
    onToast(`正在依次下载 ${readyPanels.length} 张单图`, 'info')
  }

  const handleSyncWechat = async () => {
    setBusyAction('wechat')
    try {
      const res = await syncComicToWechat({ projectId: project.id })
      onToast(`已同步 ${res.imageCount} 张漫画到微信公众号草稿箱（请到公众号后台核对发表）`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '同步公众号草稿失败，请先在设置中心配置微信公众号', 'warning')
    } finally {
      setBusyAction(null)
    }
  }

  const handleReorder = async (index: number, delta: -1 | 1) => {
    const sorted = [...project.panels].sort((a, b) => a.panelIndex - b.panelIndex)
    const target = index + delta
    if (target < 0 || target >= sorted.length) return
    const next = [...sorted]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    try {
      const updated = await patchComicProject({
        id: project.id,
        version: project.version,
        reorderPanelIds: next.map((p) => p.id),
      })
      onProjectChange(updated)
      onToast('已调整分镜顺序', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '调整顺序失败', 'warning')
    }
  }

  return (
    <section className="pa-comic__card" aria-label="生成结果">
      <div className="pa-comic__card-head">
        <h2>
          <ImageSquare size={17} weight="duotone" aria-hidden="true" />
          生成结果 · {project.styleSnapshot?.name || '手绘漫画'}（{readyPanels.length}/{project.panels.length || project.settings.resolvedPageCount} 张）
        </h2>
        <div style={{ display: 'flex', gap: 8 }}>
          {isRunning ? (
            <button type="button" className="pa-comic__btn pa-comic__btn--sm pa-comic__btn--danger" disabled={busyAction === 'cancel'} onClick={() => void handleCancel()}>
              <StopCircle size={15} aria-hidden="true" />
              {busyAction === 'cancel' ? '正在停止…' : '停止生成'}
            </button>
          ) : project.panels.length > 0 && (
            <button type="button" className="pa-comic__btn pa-comic__btn--sm" disabled={busyAction !== null} onClick={() => void handleRegenAll()}>
              <ArrowClockwise size={14} aria-hidden="true" />整组重绘
            </button>
          )}
        </div>
      </div>

      {/* 阶段状态条 */}
      <div className="pa-comic__stages" role="status" aria-live="polite">
        {STAGE_STEPS.map((step, idx) => {
          const state =
            project.stage === 'completed'
              ? 'done'
              : idx < curStageIdx
                ? 'done'
                : idx === curStageIdx && isRunning
                  ? 'active'
                  : 'idle'
          return (
            <span key={step.key} className="pa-comic__stage-step" data-state={state}>
              {idx + 1}. {step.label}
            </span>
          )
        })}
        {project.stageDetail && <span className="pa-comic__muted" style={{ marginLeft: 'auto' }}>{project.stageDetail}</span>}
      </div>

      {/* 错误提示（定位到阶段且给出下一步建议） */}
      {(project.status === 'failed' || project.status === 'cancelled') && project.errorMessage && (
        <div className="pa-comic__alert" data-tone="danger" role="alert">
          <span>
            <WarningCircle size={16} aria-hidden="true" style={{ verticalAlign: -3, marginRight: 6 }} />
            {project.errorCode ? `[${project.errorCode}] ` : ''}{project.errorMessage}
          </span>
          {project.panels.length > 0 && (
            <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => void handleRegenAll()}>
              重试绘制
            </button>
          )}
        </div>
      )}

      {/* 先预览分镜确认态 */}
      {project.status === 'awaiting_confirm' && (
        <div className="pa-comic__alert">
          <span>分镜文案与画面描述已生成，你可以先点下方任意分镜修改对白或提示词，确认后开始绘制。</span>
          <button type="button" className="pa-comic__btn pa-comic__btn--primary pa-comic__btn--sm" disabled={busyAction !== null} onClick={() => void handleConfirmStoryboard()}>
            <Play size={14} weight="fill" aria-hidden="true" />确认分镜并开始绘制
          </button>
        </div>
      )}

      {/* 视觉理解不确定项提示 */}
      {project.visionAnalysis && project.visionAnalysis.uncertainties.length > 0 && (
        <div className="pa-comic__alert">
          <span>视觉理解提示（不确定项）：{project.visionAnalysis.uncertainties.join('；')}</span>
        </div>
      )}

      {/* 分镜卡片网格 */}
      <div className="pa-comic__panel-grid">
        {[...project.panels].sort((a, b) => a.panelIndex - b.panelIndex).map((panel, sortedIdx) => {
          const assetId = panel.composedAssetId ?? panel.rawAssetId
          const lbIdx = assetId ? previewAssetIds.indexOf(assetId) : -1
          return (
            <article key={panel.id} className="pa-comic__panel-card">
              <div className="pa-comic__panel-media">
                <span className="pa-comic__panel-badge">#{String(panel.panelIndex).padStart(2, '0')}</span>
                {assetId ? (
                  <img
                    src={assetUrl(assetId)}
                    alt={`第 ${panel.panelIndex} 张：${panel.scene || panel.caption}`}
                    loading="lazy"
                    style={{ cursor: 'zoom-in' }}
                    onClick={() => lbIdx >= 0 && setLightbox({ ids: previewAssetIds, index: lbIdx })}
                  />
                ) : (
                  <span className="pa-comic__muted" style={{ padding: 12, textAlign: 'center' }}>
                    {panel.status === 'generating' ? '绘制中…' : panel.status === 'failed' ? '绘制失败' : '等待绘制'}
                  </span>
                )}
              </div>
              <div className="pa-comic__panel-body">
                <p className="pa-comic__panel-caption" title={panel.caption || panel.scene}>
                  {panel.caption || panel.scene || `第 ${panel.panelIndex} 张分镜`}
                </p>
                {panel.errorMessage && (
                  <small style={{ color: 'var(--pa-danger)', fontSize: 11 }}>{panel.errorMessage}</small>
                )}
                <div className="pa-comic__panel-actions">
                  {assetId && (
                    <button
                      type="button"
                      className="pa-comic__btn pa-comic__btn--sm"
                      onClick={() => lbIdx >= 0 && setLightbox({ ids: previewAssetIds, index: lbIdx })}
                    >
                      <Eye size={13} aria-hidden="true" />预览
                    </button>
                  )}
                  <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => onEditPanel(panel)}>
                    <PencilSimple size={13} aria-hidden="true" />改对白/重绘
                  </button>
                  {assetId && (
                    <a
                      className="pa-comic__btn pa-comic__btn--sm"
                      style={{ textDecoration: 'none' }}
                      href={assetUrl(assetId)}
                      download={`${(project.title || 'comic').slice(0, 20)}-${String(panel.panelIndex).padStart(2, '0')}.png`}
                    >
                      <DownloadSimple size={13} aria-hidden="true" />下载
                    </a>
                  )}
                  <button
                    type="button"
                    className="pa-comic__btn pa-comic__btn--sm"
                    aria-label="前移分镜"
                    disabled={sortedIdx === 0 || isRunning}
                    onClick={() => void handleReorder(sortedIdx, -1)}
                  >
                    <ArrowLeft size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="pa-comic__btn pa-comic__btn--sm"
                    aria-label="后移分镜"
                    disabled={sortedIdx === project.panels.length - 1 || isRunning}
                    onClick={() => void handleReorder(sortedIdx, 1)}
                  >
                    <ArrowRight size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </article>
          )
        })}
      </div>

      {/* 标题 / 发布文案 / 话题编辑区 */}
      <div className="pa-comic__copy-box">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <strong style={{ fontSize: 13, color: 'var(--pa-gold-light)' }}>标题与可发布文案</strong>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="pa-comic__btn pa-comic__btn--sm" disabled={busyAction === 'save-copy'} onClick={() => void handleSaveCopy()}>
              <FloppyDisk size={13} aria-hidden="true" />保存修改
            </button>
            <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => void handleCopyCopywriting()}>
              <Copy size={13} aria-hidden="true" />复制文案
            </button>
          </div>
        </div>

        <input
          type="text"
          className="pa-comic__input"
          aria-label="漫画标题"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="漫画标题"
        />
        <textarea
          className="pa-comic__input"
          rows={3}
          aria-label="发布文案"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="发布正文文案"
        />
        <input
          type="text"
          className="pa-comic__input"
          aria-label="话题标签"
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
          placeholder="话题标签（空格分隔，例如：手绘漫画 日常 治愈）"
        />
      </div>

      {/* 导出与发布操作条 */}
      <div className="pa-comic__export-bar">
        <button type="button" className="pa-comic__btn pa-comic__btn--primary" disabled={readyPanels.length === 0 || busyAction !== null} onClick={() => void handleExport('zip')}>
          <FileZip size={16} aria-hidden="true" />
          {busyAction === 'export-zip' ? '打包中…' : '导出完整 ZIP'}
        </button>
        <button type="button" className="pa-comic__btn" disabled={readyPanels.length === 0 || busyAction !== null} onClick={handleDownloadAllSingles}>
          <DownloadSimple size={15} aria-hidden="true" />下载全部单图
        </button>
        <button type="button" className="pa-comic__btn" disabled={readyPanels.length === 0 || busyAction !== null} onClick={() => void handleExport('long-image')}>
          {busyAction === 'export-long-image' ? '拼接中…' : '合成竖版长图'}
        </button>
        <button type="button" className="pa-comic__btn" disabled={readyPanels.length === 0 || busyAction !== null} onClick={() => void handleExport('grid-4')}>
          {busyAction === 'export-grid-4' ? '拼接中…' : '合成四格图'}
        </button>
        <button type="button" className="pa-comic__btn" disabled={readyPanels.length === 0 || busyAction !== null} onClick={() => void handleExport('xhs-pack')}>
          小红书图集包
        </button>
        <button type="button" className="pa-comic__btn" disabled={readyPanels.length === 0 || busyAction !== null} onClick={() => void handleSyncWechat()}>
          <PaperPlaneTilt size={15} aria-hidden="true" />
          {busyAction === 'wechat' ? '同步中…' : '公众号草稿箱'}
        </button>
      </div>

      {lightbox && (
        <Lightbox assetIds={lightbox.ids} index={lightbox.index} onClose={() => setLightbox(null)} />
      )}
    </section>
  )
}
