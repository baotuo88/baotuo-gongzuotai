import { ArrowSquareOut, DownloadSimple, Export, FolderOpen, MagnifyingGlassPlus, Warning, X } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import { computePageTypography, STORYBOOK_LAYOUTS } from '../../../shared/storybook/layout'
import type {
  StorybookDetail, StorybookExportFormat, StorybookExportRecord,
  StorybookExportVariant, StorybookLayoutId,
} from '../../../shared/storybook/types'
import * as api from '../hostClient/storybook'
import { formatLocalTime } from '../primitives'
import { StorybookLightbox, type StorybookLightboxItem } from './StorybookLightbox'
import { storybookError } from './storybookState'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

type ExportTarget = 'pdf' | 'rendered-images' | 'html' | 'zip' | 'markdown'

export function StorybookExportDialog({ detail, onClose, onExported }: {
  detail: StorybookDetail
  onClose: () => void
  onExported: () => Promise<void>
}) {
  const [exportTarget, setExportTarget] = useState<ExportTarget>('pdf')
  const [variant, setVariant] = useState<'full' | 'images'>('full')
  const [layout, setLayout] = useState<StorybookLayoutId>(detail.book.settings.pageLayout ?? 'portrait-4x5')
  const [bilingualMode, setBilingualMode] = useState<'source' | 'en-US' | 'bilingual'>('source')
  const [includeAudio, setIncludeAudio] = useState(true)
  const [allowDraft, setAllowDraft] = useState(false)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [openFeedback, setOpenFeedback] = useState('')
  const [openingKey, setOpeningKey] = useState<string | null>(null)
  const [latest, setLatest] = useState<StorybookExportRecord | null>(null)
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)

  const effectiveFormat: StorybookExportFormat = exportTarget === 'rendered-images' ? 'zip' : exportTarget
  const effectiveVariant: StorybookExportVariant = exportTarget === 'rendered-images'
    ? 'rendered-images'
    : (exportTarget === 'zip' ? variant : 'full')
  const needsLayout = exportTarget === 'pdf' || exportTarget === 'rendered-images' || exportTarget === 'html' || (exportTarget === 'zip' && variant === 'full')
  const needsLanguage = !(exportTarget === 'zip' && variant === 'images')
  const needsDraftCheck = exportTarget === 'rendered-images' || (exportTarget === 'zip' && variant === 'full')

  const ordered = useMemo(() => [...detail.pages].sort((a, b) => a.pageNo - b.pageNo), [detail.pages])
  const lightboxItems = useMemo<StorybookLightboxItem[]>(() => ordered
    .filter((p) => Boolean(p.imageAssetId))
    .map((p) => ({
      id: p.id,
      src: api.storybookAssetUrl(detail.book.id, p.imageAssetId!),
      label: p.pageNo === 0 ? `封面 · ${p.title}` : `第 ${p.pageNo} 页 · ${p.title}`,
      caption: p.text,
    })), [detail.book.id, ordered])
  const translations = detail.translations ?? []
  const missingPages = ordered.filter((p) => !p.imageAssetId || p.imageStatus !== 'success').map((p) => p.pageNo)
  const overflowChecks = ordered
    .map((page) => {
      const tr = translations.find((t) => t.pageId === page.id && t.language === 'en-US' && t.status === 'success' && t.sourceTextRevision === page.textRevision)
      const secondary = bilingualMode === 'bilingual' ? tr?.text : undefined
      return computePageTypography(page, detail.book.settings.ageBand, layout, secondary)
    })
    .filter((c) => c.overflowed)
  const exportsList = detail.exports ?? []

  const runExport = async () => {
    if (running) return
    setRunning(true)
    setError('')
    setOpenFeedback('')
    try {
      const record = await api.exportStorybook({
        bookId: detail.book.id,
        format: effectiveFormat,
        variant: effectiveVariant,
        layout,
        allowDraft,
        bilingualMode,
        includeAudio: exportTarget === 'zip' && variant === 'full' ? includeAudio : false,
      })
      setLatest(record)
      await onExported()
    } catch (cause) {
      setError(storybookError(cause))
    } finally {
      setRunning(false)
    }
  }

  const openLocal = async (exportId: string, target: 'file' | 'folder') => {
    const key = `${exportId}:${target}`
    if (openingKey) return
    setOpeningKey(key)
    setError('')
    setOpenFeedback('')
    try {
      const res = await api.openStorybookExport(exportId, target)
      setOpenFeedback(target === 'folder' ? `已打开文件所在目录：${res.fileName}` : `已打开本地文件：${res.fileName}`)
    } catch (cause) {
      setError(storybookError(cause))
    } finally {
      setOpeningKey(null)
    }
  }

  return (
    <div className="pa-sb-modal-backdrop" role="dialog" aria-modal="true" aria-label="导出童话书">
      <div className="pa-sb-modal pa-panel">
        <header className="pa-sb-heading">
          <div>
            <h2>导出童话书</h2>
            <p className="pa-sb-hint">导出使用开始瞬间的固定版本快照；不包含原照、角色设定图、提示词或模型凭据。</p>
          </div>
          <button type="button" className="pa-secondary-button" onClick={onClose} aria-label="关闭导出窗口">
            <X size={18} aria-hidden="true" />关闭
          </button>
        </header>

        {lightboxItems.length > 0 && (
          <section className="pa-sb-export-gallery" aria-label="插画大图预览">
            <div className="pa-sb-heading">
              <span className="pa-sb-hint">已生成插画（{lightboxItems.length} 张，点击任意缩略图查看大图，支持 ← / → 切换）</span>
              <button type="button" className="pa-secondary-button" onClick={() => setLightboxIndex(0)}>
                <MagnifyingGlassPlus size={15} aria-hidden="true" />查看大图预览
              </button>
            </div>
            <div className="pa-sb-export-thumbs">
              {lightboxItems.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  className="pa-sb-export-thumb"
                  aria-label={`查看大图：${item.label}`}
                  onClick={() => setLightboxIndex(idx)}
                >
                  <img src={item.src} alt={item.label} loading="lazy" />
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        <div className="pa-sb-fields">
          <label>
            导出格式
            <select value={exportTarget} disabled={running} onChange={(e) => setExportTarget(e.target.value as ExportTarget)}>
              <option value="pdf">PDF 绘本（逐页独立版面，文字可选可搜索）</option>
              <option value="rendered-images">图文图片包（每页渲染为带文字 PNG 图片，解压可直接上传）</option>
              <option value="html">离线静态 HTML（单文件可离线打开）</option>
              <option value="zip">ZIP 完整包 / 纯插画包（含 manifest）</option>
              <option value="markdown">Markdown 故事正文（story.md）</option>
            </select>
          </label>

          {exportTarget === 'rendered-images' && (
            <p className="pa-sb-hint">每页将插画与排版文字合成为高清 PNG（pages/000-cover.png、001.png…），打包为 ZIP 下载，解压即可直接上传发布。</p>
          )}

          {exportTarget === 'zip' && (
            <label>
              ZIP 打包模式
              <select value={variant} disabled={running} onChange={(e) => setVariant(e.target.value as 'full' | 'images')}>
                <option value="full">完整包（含 book.pdf + index.html + story.md + images/ + manifest.json）</option>
                <option value="images">纯插画包（仅原始插画 images/ + manifest.json，不含文字）</option>
              </select>
            </label>
          )}

          {needsLayout && (
            <label>
              排版尺寸
              <select value={layout} disabled={running} onChange={(e) => setLayout(e.target.value as StorybookLayoutId)}>
                {Object.values(STORYBOOK_LAYOUTS).map((spec) => (
                  <option key={spec.id} value={spec.id}>{spec.label}</option>
                ))}
              </select>
            </label>
          )}

          {needsLanguage && (
            <label>
              文本语言版本
              <select value={bilingualMode} disabled={running} onChange={(e) => setBilingualMode(e.target.value as 'source' | 'en-US' | 'bilingual')}>
                <option value="source">简体中文原文</option>
                <option value="bilingual">中英双语上下对照（自动检查双语溢出）</option>
                <option value="en-US">纯英文译本（需已生成译文）</option>
              </select>
            </label>
          )}

          {exportTarget === 'zip' && variant === 'full' && (
            <label className="pa-sb-inline-check">
              <input type="checkbox" checked={includeAudio} disabled={running} onChange={(e) => setIncludeAudio(e.target.checked)} />
              <span>打包已生成且未过期的有声朗读（生成零外网请求的离线有声阅读器）</span>
            </label>
          )}
        </div>

        {missingPages.length > 0 && (
          <div className="pa-sb-warning" role="status">
            <p><Warning size={16} aria-hidden="true" /> 当前有 {missingPages.length} 页缺少可用插画（页码：{missingPages.map((n) => n === 0 ? '封面' : `P${n}`).join('、')}）。</p>
            {needsDraftCheck && (
              <label className="pa-sb-inline-check">
                <input type="checkbox" checked={allowDraft} disabled={running} onChange={(e) => setAllowDraft(e.target.checked)} />
                <span>允许导出草稿包（将在 manifest.json 中明确标明缺页，不冒充完本）</span>
              </label>
            )}
          </div>
        )}

        {overflowChecks.length > 0 && (
          <div className="pa-sb-warning" role="status">
            <strong>排版溢出提示（{overflowChecks.length} 页）：</strong>
            <ul>
              {overflowChecks.map((item) => (
                <li key={item.pageId}>{item.suggestion}</li>
              ))}
            </ul>
          </div>
        )}

        {error && <div className="pa-sb-error" role="alert">{error}</div>}
        {openFeedback && <div className="pa-sb-notice" role="status">{openFeedback}</div>}
        {latest && latest.status === 'success' && (
          <div className="pa-sb-notice" role="status">
            <span>导出完成：{latest.fileName}（{formatBytes(latest.sizeBytes)}）</span>
            <div className="pa-sb-actions">
              <a className="pa-primary-button" href={api.storybookExportDownloadUrl(latest.id)} download={latest.fileName}>
                <DownloadSimple size={16} aria-hidden="true" />立即下载
              </a>
              <button
                type="button"
                className="pa-secondary-button"
                disabled={openingKey !== null}
                onClick={() => void openLocal(latest.id, 'file')}
              >
                <ArrowSquareOut size={16} aria-hidden="true" />{openingKey === `${latest.id}:file` ? '正在打开…' : '打开本地文件'}
              </button>
              <button
                type="button"
                className="pa-secondary-button"
                disabled={openingKey !== null}
                onClick={() => void openLocal(latest.id, 'folder')}
              >
                <FolderOpen size={16} aria-hidden="true" />{openingKey === `${latest.id}:folder` ? '正在打开…' : '打开所在目录'}
              </button>
            </div>
          </div>
        )}

        <div className="pa-sb-actions">
          <button
            type="button"
            className="pa-primary-button"
            disabled={running || !ordered.length || (needsDraftCheck && missingPages.length > 0 && !allowDraft)}
            onClick={() => void runExport()}
          >
            <Export size={16} aria-hidden="true" />{running ? '正在渲染并打包…' : '开始导出'}
          </button>
          <button type="button" className="pa-secondary-button" disabled={running} onClick={onClose}>取消</button>
        </div>

        <section className="pa-sb-section" aria-label="历史导出记录">
          <h3>最近导出记录（{exportsList.length}）</h3>
          {exportsList.length ? (
            <ul className="pa-sb-task-list">
              {exportsList.map((rec) => (
                <li key={rec.id}>
                  <strong>{rec.format.toUpperCase()}{rec.format === 'zip' ? ` · ${rec.variant === 'rendered-images' ? '图文图片' : rec.variant === 'images' ? '纯图' : '完整'}` : ''}</strong>
                  <span>{rec.fileName} · {rec.status === 'success' ? formatBytes(rec.sizeBytes) : rec.status} · v{rec.bookRevision}</span>
                  <small>{formatLocalTime(rec.createdAt)}</small>
                  {rec.status === 'success' && (
                    <div className="pa-sb-actions">
                      <a className="pa-secondary-button" href={api.storybookExportDownloadUrl(rec.id)} download={rec.fileName}>
                        <DownloadSimple size={15} aria-hidden="true" />下载
                      </a>
                      <button
                        type="button"
                        className="pa-secondary-button"
                        disabled={openingKey !== null}
                        onClick={() => void openLocal(rec.id, 'file')}
                      >
                        <ArrowSquareOut size={15} aria-hidden="true" />{openingKey === `${rec.id}:file` ? '打开中…' : '打开文件'}
                      </button>
                      <button
                        type="button"
                        className="pa-secondary-button"
                        disabled={openingKey !== null}
                        onClick={() => void openLocal(rec.id, 'folder')}
                      >
                        <FolderOpen size={15} aria-hidden="true" />{openingKey === `${rec.id}:folder` ? '打开中…' : '打开目录'}
                      </button>
                    </div>
                  )}
                  {rec.errorMessage && <p className="pa-sb-error">{rec.errorMessage}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="pa-sb-hint">还没有导出记录。</p>
          )}
        </section>
      </div>
      {lightboxIndex !== null && lightboxItems.length > 0 && (
        <StorybookLightbox
          items={lightboxItems}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>
  )
}
