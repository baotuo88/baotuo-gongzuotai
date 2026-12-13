import { PaperPlaneTilt, X } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { createWechatArticleDraft, getWechatChannelConfig, type WechatChannelSummary } from '../hostClient'
import { processImage } from '../imageProcessing'
import { buildWechatArticleHtml } from '../wechatHtml'
import { WECHAT_ARTICLE_THEMES, type WechatArticleTheme } from '../../../shared/wechatArticleThemes'

const articleThemeOptions = Object.entries(WECHAT_ARTICLE_THEMES) as Array<[WechatArticleTheme, typeof WECHAT_ARTICLE_THEMES[WechatArticleTheme]]>

export function ArticleDraftModal({ title: initialTitle, content, onClose, onToast }: {
  title: string
  content: string
  onClose: () => void
  onToast: (message: string, tone?: 'info' | 'success' | 'warning') => void
}) {
  const [title, setTitle] = useState(initialTitle.trim().slice(0, 64))
  const [author, setAuthor] = useState('')
  const [digest, setDigest] = useState('')
  const [theme, setTheme] = useState<WechatArticleTheme>('classic')
  const [coverDataUrl, setCoverDataUrl] = useState('')
  const [coverPreview, setCoverPreview] = useState('')
  const [channel, setChannel] = useState<WechatChannelSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [processingCover, setProcessingCover] = useState(false)
  const dialogRef = useRef<HTMLFormElement>(null)

  useEffect(() => {
    let cancelled = false
    getWechatChannelConfig().then((config) => {
      if (!cancelled) { setChannel(config); setAuthor(config.defaultAuthor) }
    }).catch(() => { if (!cancelled) setChannel(null) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogRef.current?.querySelector<HTMLInputElement>('input')?.focus()
    const keepFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !dialogRef.current) return
      const controls = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]'))
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (!first) { event.preventDefault(); dialogRef.current.focus(); return }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', keepFocus)
    return () => { window.removeEventListener('keydown', keepFocus); previousFocus?.focus() }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy && !processingCover) onClose() }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, processingCover, onClose])

  const chooseCover = async (file?: File) => {
    if (!file) return
    if (!file.type.startsWith('image/')) { onToast('请选择图片文件作为文章封面', 'warning'); return }
    if (file.size > 20 * 1024 * 1024) { onToast('原始封面不能超过 20MB，请先缩小图片', 'warning'); return }
    setProcessingCover(true)
    setCoverDataUrl('')
    setCoverPreview('')
    const objectUrl = URL.createObjectURL(file)
    try {
      let result: Blob | null = null
      for (const quality of [0.82, 0.72, 0.62, 0.52, 0.42]) {
        result = await processImage(objectUrl, { format: 'image/jpeg', quality, cover: { width: 900, height: 383 } })
        if (result.size <= 2 * 1024 * 1024) break
      }
      if (!result || result.size > 2 * 1024 * 1024) throw new Error('封面压缩后仍超过 2MB，请换一张图片')
      const dataUrl = await blobToDataUrl(result)
      setCoverDataUrl(dataUrl)
      setCoverPreview(dataUrl)
    } catch (cause) { onToast(cause instanceof Error ? cause.message : '封面处理失败', 'warning') }
    finally { URL.revokeObjectURL(objectUrl); setProcessingCover(false) }
  }

  const sync = async () => {
    if (busy || processingCover) return
    if (!channel?.configured) { onToast('请先在设置中心配置并测试公众号账号', 'warning'); return }
    if (!coverDataUrl) { onToast('请先选择文章封面', 'warning'); return }
    setBusy(true)
    try {
      const result = await createWechatArticleDraft({ title: title.trim(), author: author.trim(), digest: digest.trim(), content, coverDataUrl, theme })
      onToast(`长文已同步到公众号草稿箱（${result.mediaId.slice(0, 8)}…），请前往公众号后台审核并发布`, 'success')
      onClose()
    } catch (cause) { onToast(cause instanceof Error ? cause.message : '同步公众号长文草稿失败', 'warning') }
    finally { setBusy(false) }
  }

  return <div className="pa-modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget && !busy && !processingCover) onClose() }}>
    <form ref={dialogRef} tabIndex={-1} aria-busy={busy || processingCover} className="pa-modal pa-graphic-publish pa-article-draft" role="dialog" aria-modal="true" aria-labelledby="pa-article-draft-title" onSubmit={(event) => event.preventDefault()} onClick={(event) => event.stopPropagation()}>
      <div className="pa-modal__head"><div><h3 id="pa-article-draft-title">同步长文到公众号草稿</h3><p>只创建草稿，不会直接发布；发布前请在公众号后台校对排版与事实。</p></div><button type="button" className="pa-icon-button" aria-label="关闭长文发布面板" disabled={busy || processingCover} onClick={onClose}><X aria-hidden="true" size={18} /></button></div>
      <div className="pa-modal__body">
        <div className="pa-graphic-publish__meta">
          <label className="pa-field pa-field--full"><span>文章标题 <b aria-hidden="true">*</b></span><input disabled={busy} required maxLength={64} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <label className="pa-field"><span>作者</span><input disabled={busy} maxLength={16} value={author} onChange={(event) => setAuthor(event.target.value)} /></label>
          <label className="pa-field"><span>摘要</span><input disabled={busy} maxLength={120} value={digest} onChange={(event) => setDigest(event.target.value)} placeholder="可选，最多 120 字" /></label>
          <label className="pa-field"><span>排版主题</span><select disabled={busy} value={theme} onChange={(event) => setTheme(event.target.value as WechatArticleTheme)}>{articleThemeOptions.map(([id, option]) => <option key={id} value={id}>{option.label}</option>)}</select></label>
        </div>
        <label className="pa-field pa-article-draft__cover"><span>文章封面 <b aria-hidden="true">*</b> · 自动裁切为横版 JPEG</span><input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || processingCover} onChange={(event) => void chooseCover(event.currentTarget.files?.[0])} />{coverPreview && <img src={coverPreview} alt="公众号文章封面预览" />}</label>
        {processingCover && <p role="status" className="pa-graphic-publish__progress">正在处理封面…</p>}
        <section className="pa-article-draft__preview" aria-label="公众号文章排版预览">
          <div className="pa-graphic-section-head"><h4>排版预览</h4><span>{WECHAT_ARTICLE_THEMES[theme].label}</span></div>
          <iframe title="公众号文章排版预览" sandbox="" referrerPolicy="no-referrer" srcDoc={buildWechatArticleHtml({ title, content, theme })} />
        </section>
        <p className="pa-graphic-publish__notice">{channel?.configured ? '正文会按安全 Markdown 子集排版（标题、段落、列表、引用、加粗和行内代码）；请在公众号草稿箱确认最终显示效果。文章和封面由服务端提交至当前启用账号的草稿箱。' : '尚未配置公众号，请先前往设置中心添加 AppID 和 AppSecret。'}</p>
      </div>
      <div className="pa-modal__actions"><button type="button" className="pa-secondary-button" disabled={busy || processingCover} onClick={onClose}>取消</button><button type="button" className="pa-primary-button" disabled={busy || processingCover || !title.trim() || !coverDataUrl || !channel?.configured} onClick={() => void sync()}><PaperPlaneTilt aria-hidden="true" size={17} />{busy ? '同步中…' : '创建公众号草稿'}</button></div>
    </form>
  </div>
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('封面转换失败'))
    reader.onerror = () => reject(new Error('封面转换失败'))
    reader.readAsDataURL(blob)
  })
}
