import { Copy, DownloadSimple, UploadSimple, WarningCircle, X } from '@phosphor-icons/react'
import { useRef, useState } from 'react'
import {
  BLANK_STYLE_TEMPLATE_MD,
  FILLED_STYLE_TEMPLATE_JSON,
  FILLED_STYLE_TEMPLATE_MD,
} from '../../../shared/comic/builtinStyles'
import { confirmComicStyleImport, previewComicStyleImport } from '../hostClient'
import type { ComicStyleDefinition, ComicToast } from './types'

export function StyleImportModal({
  onClose,
  onImported,
  onToast,
}: {
  onClose: () => void
  onImported: (style: ComicStyleDefinition) => void
  onToast: ComicToast
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [format, setFormat] = useState<'md' | 'txt' | 'json' | 'zip'>('md')
  const [textContent, setTextContent] = useState('')
  const [zipBase64, setZipBase64] = useState('')
  const [zipFileName, setZipFileName] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<{
    style: Omit<ComicStyleDefinition, 'id' | 'isBuiltin'>
    warnings: string[]
    referenceCount: number
    conflictStyleName: string | null
  } | null>(null)
  const [conflictStrategy, setConflictStrategy] = useState<'save-as-new' | 'overwrite'>('save-as-new')
  const [editableName, setEditableName] = useState('')
  const [editablePositive, setEditablePositive] = useState('')

  const copyText = async (content: string, label: string) => {
    try {
      await navigator.clipboard.writeText(content)
      onToast(`已复制${label}`, 'success')
    } catch {
      onToast('剪贴板写入失败，请手动下载模板', 'warning')
    }
  }

  const downloadFile = (content: string, fileName: string, mime = 'text/plain;charset=utf-8') => {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleFile = async (file: File) => {
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.zip')) {
      setFormat('zip')
      setZipFileName(file.name)
      const buf = new Uint8Array(await file.arrayBuffer())
      let bin = ''
      for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i])
      setZipBase64(btoa(bin))
      setTextContent('')
      setPreview(null)
      return
    }
    const text = await file.text()
    if (lower.endsWith('.json')) setFormat('json')
    else if (lower.endsWith('.txt')) setFormat('txt')
    else setFormat('md')
    setTextContent(text)
    setZipBase64('')
    setZipFileName('')
    setPreview(null)
  }

  const runPreview = async () => {
    if (format === 'zip' && !zipBase64) {
      onToast('请先选择 ZIP 风格包文件', 'warning')
      return
    }
    if (format !== 'zip' && !textContent.trim()) {
      onToast('请先粘贴风格内容或上传文件', 'warning')
      return
    }
    setBusy(true)
    try {
      const res = await previewComicStyleImport({
        format,
        textContent: format === 'zip' ? undefined : textContent,
        zipBase64: format === 'zip' ? zipBase64 : undefined,
      })
      setPreview({
        style: res.preview.style,
        warnings: res.preview.warnings,
        referenceCount: res.preview.referenceCount,
        conflictStyleName: res.conflictStyleName,
      })
      setEditableName(res.preview.style.name)
      setEditablePositive(res.preview.style.prompts.positive)
      onToast('安全校验与解析通过，确认后即可保存到我的风格', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '导入解析失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  const runConfirm = async () => {
    if (!preview) return
    setBusy(true)
    try {
      const res = await confirmComicStyleImport({
        format,
        textContent: format === 'zip' ? undefined : textContent,
        zipBase64: format === 'zip' ? zipBase64 : undefined,
        overrideStyle: {
          name: editableName.trim() || preview.style.name,
          prompts: {
            ...preview.style.prompts,
            positive: editablePositive.trim() || preview.style.prompts.positive,
          },
        },
        conflictStrategy,
      })
      onImported(res.style)
      onToast(`已导入风格「${res.style.name}」`, 'success')
      onClose()
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '保存导入风格失败', 'warning')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pa-comic__modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="pa-comic__modal" role="dialog" aria-modal="true" aria-labelledby="pa-comic-style-import-title">
        <div className="pa-comic__modal-head">
          <h3 id="pa-comic-style-import-title">导入画风 / 下载模板（MD · TXT · JSON · ZIP）</h3>
          <button type="button" className="pa-comic__btn pa-comic__btn--sm" aria-label="关闭" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="pa-comic__modal-body">
          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong style={{ fontSize: 13, color: 'var(--pa-gold-light)' }}>1. 复制或下载标准模板（普通用户无需懂英文或 JSON）</strong>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => void copyText(BLANK_STYLE_TEMPLATE_MD, '空白 MD 模板')}>
                <Copy size={14} aria-hidden="true" />复制空白模板
              </button>
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => void copyText(FILLED_STYLE_TEMPLATE_MD, '已填好示例模板')}>
                <Copy size={14} aria-hidden="true" />复制示例模板
              </button>
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => downloadFile(BLANK_STYLE_TEMPLATE_MD, 'style-template-blank.md', 'text/markdown;charset=utf-8')}>
                <DownloadSimple size={14} aria-hidden="true" />下载空白 MD
              </button>
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => downloadFile(FILLED_STYLE_TEMPLATE_MD, 'style-template-example.txt')}>
                <DownloadSimple size={14} aria-hidden="true" />下载示例 TXT
              </button>
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => downloadFile(FILLED_STYLE_TEMPLATE_JSON, 'style-template.json', 'application/json;charset=utf-8')}>
                <DownloadSimple size={14} aria-hidden="true" />下载标准 JSON
              </button>
            </div>
          </section>

          <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong style={{ fontSize: 13, color: 'var(--pa-gold-light)' }}>2. 上传文件或直接粘贴内容</strong>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <input
                ref={fileRef}
                type="file"
                accept=".md,.txt,.json,.zip"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f) void handleFile(f)
                }}
              />
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => fileRef.current?.click()}>
                <UploadSimple size={14} aria-hidden="true" />选择 MD / TXT / JSON / ZIP 文件
              </button>
              <div className="pa-comic__tabs">
                {(['md', 'txt', 'json', 'zip'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    className="pa-comic__tab"
                    data-active={format === fmt}
                    onClick={() => { setFormat(fmt); setPreview(null) }}
                  >
                    {fmt.toUpperCase()}
                  </button>
                ))}
              </div>
            </div>

            {format === 'zip' ? (
              <div className="pa-comic__alert">
                <span>
                  {zipFileName
                    ? `已加载 ZIP 风格包：${zipFileName}（导入时会执行路径穿越、符号链接、压缩炸弹、可执行文件与密钥扫描）`
                    : '请点击上方按钮选择包含 style.json 的 ZIP 风格包。'}
                </span>
              </div>
            ) : (
              <textarea
                className="pa-comic__input"
                rows={6}
                value={textContent}
                onChange={(e) => { setTextContent(e.target.value); setPreview(null) }}
                placeholder={format === 'json' ? '粘贴标准 style.json 内容…' : '粘贴 MD/TXT 模板或直接写一段风格描述（不依赖 AI 也能直接导入）…'}
              />
            )}
          </section>

          {preview && (
            <section style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: 10, background: 'var(--pa-bg-soft)', border: '1px solid var(--pa-border)' }}>
              <strong style={{ fontSize: 13, color: 'var(--pa-success)' }}>3. 校验预览（确认后保存到「我的风格」）</strong>
              {preview.warnings.length > 0 && (
                <div className="pa-comic__alert">
                  <span><WarningCircle size={15} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />{preview.warnings.join('；')}</span>
                </div>
              )}
              {preview.conflictStyleName && (
                <div className="pa-comic__alert">
                  <span>已存在同名风格「{preview.conflictStyleName}」，请选择处理方式：</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <input type="radio" checked={conflictStrategy === 'save-as-new'} onChange={() => setConflictStrategy('save-as-new')} />
                      另存为新风格
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <input type="radio" checked={conflictStrategy === 'overwrite'} onChange={() => setConflictStrategy('overwrite')} />
                      明确覆盖原风格
                    </label>
                  </div>
                </div>
              )}
              <div className="pa-comic__field-grid">
                <label className="pa-comic__field">
                  <span>风格名称</span>
                  <input type="text" className="pa-comic__input" value={editableName} onChange={(e) => setEditableName(e.target.value)} />
                </label>
                <label className="pa-comic__field">
                  <span>参考图数量</span>
                  <input type="text" className="pa-comic__input" value={`${preview.referenceCount} 张（已通过图片头校验）`} readOnly />
                </label>
                <label className="pa-comic__field pa-comic__field--full">
                  <span>正向绘画提示词（可保存前微调）</span>
                  <textarea className="pa-comic__input" rows={2} value={editablePositive} onChange={(e) => setEditablePositive(e.target.value)} />
                </label>
              </div>
            </section>
          )}
        </div>

        <div className="pa-comic__modal-foot">
          <button type="button" className="pa-comic__btn" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className="pa-comic__btn" disabled={busy} onClick={() => void runPreview()}>
            {busy ? '校验中…' : '校验并预览'}
          </button>
          <button type="button" className="pa-comic__btn pa-comic__btn--primary" disabled={busy || !preview} onClick={() => void runConfirm()}>
            确认保存到我的风格
          </button>
        </div>
      </div>
    </div>
  )
}
