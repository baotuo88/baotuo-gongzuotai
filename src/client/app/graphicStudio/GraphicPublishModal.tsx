import { PaperPlaneTilt, X } from '@phosphor-icons/react'
import { useEffect, useState } from 'react'
import { assetUrl, createWechatDraft, getWechatChannelConfig, type StoryboardPage, type WechatChannelSummary } from '../hostClient'
import { processImage } from '../imageProcessing'

interface PublishPage {
  page: StoryboardPage
  assetId: string
}

interface Toast {
  (message: string, tone?: 'info' | 'success' | 'warning'): void
}

export function GraphicPublishModal({ pages, initialTitle, onClose, onToast }: {
  pages: PublishPage[]
  initialTitle: string
  onClose: () => void
  onToast: Toast
}) {
  const [title, setTitle] = useState(initialTitle.trim().slice(0, 64))
  const [author, setAuthor] = useState('')
  const [digest, setDigest] = useState(initialTitle.trim().slice(0, 120))
  const [captions, setCaptions] = useState<string[]>(() => pages.map(() => ''))
  const [channel, setChannel] = useState<WechatChannelSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')

  useEffect(() => {
    let cancelled = false
    getWechatChannelConfig().then((config) => {
      if (cancelled) return
      setChannel(config)
      setAuthor(config.defaultAuthor)
    }).catch(() => { if (!cancelled) setChannel(null) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busy, onClose])

  const syncDraft = async () => {
    if (!channel?.configured) {
      onToast('请先在「设置中心 → 微信公众号」配置并测试账号', 'warning')
      return
    }
    const selected = pages.slice(0, 8)
    if (!title.trim() || !selected.length) return
    setBusy(true)
    try {
      const images: Array<{ dataUrl: string; caption: string }> = []
      for (let index = 0; index < selected.length; index += 1) {
        setProgress(`正在处理图片 ${index + 1}/${selected.length}`)
        const blob = await jpegWithinLimit(assetUrl(selected[index].assetId), 900 * 1024, [0.82, 0.72, 0.62, 0.52])
        images.push({ dataUrl: await blobToDataUrl(blob), caption: captions[index]?.trim() ?? '' })
      }
      setProgress('正在生成公众号封面')
      const cover = await jpegWithinLimit(assetUrl(selected[0].assetId), 63 * 1024, [0.76, 0.64, 0.52, 0.4], { width: 900, height: 383 })
      setProgress('正在同步到公众号草稿箱')
      const result = await createWechatDraft({
        title: title.trim(),
        author: author.trim(),
        digest: digest.trim(),
        images,
        coverDataUrl: await blobToDataUrl(cover),
      })
      onToast(`已同步 ${result.imageCount} 张图片到公众号草稿箱，请到公众号后台审核并发表`, 'success')
      onClose()
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '同步公众号草稿失败，可检查配置后重试', 'warning')
    } finally {
      setBusy(false)
      setProgress('')
    }
  }

  return (
    <div className="pa-modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose() }}>
      <form className="pa-modal pa-graphic-publish" role="dialog" aria-modal="true" aria-labelledby="pa-graphic-publish-title" onSubmit={(event) => event.preventDefault()} onClick={(event) => event.stopPropagation()}>
        <div className="pa-modal__head">
          <div><h3 id="pa-graphic-publish-title">同步公众号草稿</h3><p>校对文章信息后同步到已启用账号；这不会直接发布文章。</p></div>
          <button type="button" className="pa-icon-button" aria-label="关闭发布面板" disabled={busy} onClick={onClose}><X aria-hidden="true" size={18} /></button>
        </div>
        <div className="pa-modal__body">
          <div className="pa-graphic-publish__meta">
            <label className="pa-field pa-field--full"><span>文章标题 <b aria-hidden="true">*</b></span><input autoFocus required maxLength={64} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
            <label className="pa-field"><span>作者</span><input maxLength={16} value={author} onChange={(event) => setAuthor(event.target.value)} /></label>
            <label className="pa-field"><span>摘要</span><input maxLength={120} value={digest} onChange={(event) => setDigest(event.target.value)} /></label>
          </div>
          <div className="pa-graphic-publish__preview" aria-label="草稿图片预览">
            {pages.slice(0, 8).map((item, index) => (
              <div className="pa-graphic-publish__item" key={item.assetId}>
                <img src={assetUrl(item.assetId)} alt={`第 ${index + 1} 页：${item.page.title}`} />
                <label className="pa-field"><span>图注 {index + 1}</span><textarea rows={2} maxLength={200} value={captions[index] ?? ''} placeholder="可选，默认不添加重复图注" onChange={(event) => setCaptions((current) => current.map((value, captionIndex) => captionIndex === index ? event.target.value : value))} /></label>
              </div>
            ))}
          </div>
          <p className="pa-graphic-publish__notice">
            {pages.length > 8 ? `公众号文章最多同步 8 张图，本次使用前 8 张；` : ''}
            {channel?.configured ? '将同步至当前启用的公众号草稿箱，需到后台确认后发布。' : '尚未配置公众号，请先前往设置中心添加 AppID 和 AppSecret。'}
          </p>
          {progress && <p className="pa-graphic-publish__progress" role="status" aria-live="polite">{progress}</p>}
        </div>
        <div className="pa-modal__actions">
          <button type="button" className="pa-secondary-button" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className="pa-primary-button" disabled={busy || !title.trim() || !pages.length || !channel?.configured} onClick={() => void syncDraft()}>
            <PaperPlaneTilt aria-hidden="true" size={17} />{busy ? '同步中…' : '同步到草稿箱'}
          </button>
        </div>
      </form>
    </div>
  )
}

async function jpegWithinLimit(src: string, maxBytes: number, qualities: number[], cover?: { width: number; height: number }): Promise<Blob> {
  let result: Blob | null = null
  for (const quality of qualities) {
    result = await processImage(src, { format: 'image/jpeg', quality, ...(cover ? { cover } : { maxWidth: 900 }) })
    if (result.size <= maxBytes) return result
  }
  if (!result) throw new Error('图片处理失败')
  if (result.size > maxBytes) throw new Error(`图片压缩后仍超过 ${Math.ceil(maxBytes / 1024)}KB，请更换图片`)
  return result
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片转换失败'))
    reader.onerror = () => reject(new Error('图片转换失败'))
    reader.readAsDataURL(blob)
  })
}
