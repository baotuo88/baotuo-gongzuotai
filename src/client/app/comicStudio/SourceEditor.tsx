import {
  ArrowDown,
  ArrowUp,
  ImageSquare,
  Trash,
  UploadSimple,
  WarningCircle,
} from '@phosphor-icons/react'
import { useRef, useState } from 'react'
import {
  MAX_SINGLE_IMAGE_BYTES,
  MAX_SOURCE_IMAGES,
  parseSafeClipboardHtml,
} from '../../../shared/comic/validation'
import { assetUrl, uploadComicImage } from '../hostClient'
import { extractImageFilesFromClipboard } from '../pasteImages'
import type { ComicToast, SourceBlock, SourceImagePurpose } from './types'

const PURPOSE_LABELS: Record<SourceImagePurpose, string> = {
  content: '故事素材（理解剧情）',
  style: '画风参考（仅学画风）',
  character: '角色参考（固定形象）',
}

export function SourceEditor({
  textValue,
  onTextChange,
  imageBlocks,
  onImageBlocksChange,
  manualImageNotes,
  onManualImageNotesChange,
  needsVisionNotice,
  onToast,
}: {
  textValue: string
  onTextChange: (next: string) => void
  imageBlocks: SourceBlock[]
  onImageBlocksChange: (next: SourceBlock[]) => void
  manualImageNotes: string
  onManualImageNotesChange: (next: string) => void
  needsVisionNotice: boolean
  onToast: ComicToast
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [remoteUrlsNotice, setRemoteUrlsNotice] = useState<string[]>([])

  const uploadFiles = async (files: File[], defaultPurpose: SourceImagePurpose = 'content') => {
    const validFiles = files.filter((f) => f.type.startsWith('image/'))
    if (validFiles.length === 0) return
    if (imageBlocks.length + validFiles.length > MAX_SOURCE_IMAGES) {
      onToast(`单次最多添加 ${MAX_SOURCE_IMAGES} 张素材图片`, 'warning')
      return
    }
    setUploading(true)
    const added: SourceBlock[] = []
    try {
      for (const file of validFiles) {
        if (file.size > MAX_SINGLE_IMAGE_BYTES) {
          onToast(`图片「${file.name}」超过 20MB 上限，已跳过`, 'warning')
          continue
        }
        const asset = await uploadComicImage(file, file.name || `paste-${Date.now()}.png`, defaultPurpose)
        added.push({
          id: `img-${asset.id.slice(0, 8)}-${Date.now()}`,
          type: 'image',
          order: imageBlocks.length + added.length,
          assetId: asset.id,
          purpose: defaultPurpose,
          name: asset.name,
          mimeType: asset.mimeType,
        })
      }
      if (added.length > 0) {
        onImageBlocksChange([...imageBlocks, ...added].map((b, i) => ({ ...b, order: i })))
        onToast(`已添加 ${added.length} 张素材图片`, 'success')
      }
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '图片上传失败', 'warning')
    } finally {
      setUploading(false)
    }
  }

  const handlePaste = async (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = event.clipboardData
    if (!dt) return

    const html = dt.getData('text/html')
    const plain = dt.getData('text/plain')
    const directFiles = extractImageFilesFromClipboard(dt)

    // 混合 HTML 图文或带图片文件时拦截默认粘贴，按序解析并去重。
    if (directFiles.length > 0 || (html && /<img\b/i.test(html))) {
      event.preventDefault()
      const fragments = html ? parseSafeClipboardHtml(html) : []
      const textChunks: string[] = []
      const remoteUrls: string[] = []
      const dataUrlFiles: File[] = []
      const seenDataUrls = new Set<string>()

      for (const frag of fragments) {
        if (frag.type === 'text') {
          textChunks.push(frag.value)
        } else if (frag.type === 'remote-image-url') {
          remoteUrls.push(frag.value)
        } else if (frag.type === 'image-data' && !seenDataUrls.has(frag.value)) {
          seenDataUrls.add(frag.value)
          const f = dataUrlToFile(frag.value, `clipboard-${dataUrlFiles.length + 1}.png`)
          if (f) dataUrlFiles.push(f)
        }
      }

      const mergedText = textChunks.length > 0 ? textChunks.join('\n\n') : plain
      if (mergedText.trim()) {
        const prefix = textValue.trim() ? `${textValue}\n\n` : ''
        onTextChange(`${prefix}${mergedText.replace(/\r\n/g, '\n')}`)
      }

      // 同一剪贴板中 directFiles 与 dataUrlFiles 去重：优先使用二进制文件列表。
      const filesToUpload = directFiles.length > 0 ? directFiles : dataUrlFiles
      if (filesToUpload.length > 0) {
        await uploadFiles(filesToUpload, 'content')
      }

      if (remoteUrls.length > 0) {
        setRemoteUrlsNotice(remoteUrls.slice(0, 5))
        onToast(`检测到 ${remoteUrls.length} 个远程图片链接；出于安全策略未自动抓取，请保存后上传或直接复制图片本身`, 'info')
      }
      return
    }

    // 仅粘贴远程 URL 时不擅自抓取，提示用户上传图片。
    if (plain && /^https?:\/\/\S+\.(?:png|jpe?g|webp|gif)(?:\?\S*)?$/i.test(plain.trim())) {
      setRemoteUrlsNotice([plain.trim()])
      onToast('检测到远程图片地址；出于安全策略不会自动下载远程链接，请本地上传或直接复制图片粘贴', 'info')
    }
  }

  const moveBlock = (index: number, delta: -1 | 1) => {
    const target = index + delta
    if (target < 0 || target >= imageBlocks.length) return
    const next = [...imageBlocks]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    onImageBlocksChange(next.map((b, i) => ({ ...b, order: i })))
  }

  const updatePurpose = (id: string, purpose: SourceImagePurpose) => {
    onImageBlocksChange(imageBlocks.map((b) => (b.id === id ? { ...b, purpose } : b)))
  }

  const removeBlock = (id: string) => {
    onImageBlocksChange(imageBlocks.filter((b) => b.id !== id).map((b, i) => ({ ...b, order: i })))
  }

  const clearAll = () => {
    onTextChange('')
    onImageBlocksChange([])
    onManualImageNotesChange('')
    setRemoteUrlsNotice([])
  }

  return (
    <section className="pa-comic__card" aria-label="创作素材">
      <div className="pa-comic__card-head">
        <h2><ImageSquare size={17} weight="duotone" aria-hidden="true" />创作素材</h2>
        <span className="pa-comic__muted">支持纯文字、纯图片或图文混合</span>
      </div>

      <div
        className="pa-comic__dropzone"
        data-dragging={dragging}
        onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          const dropped = Array.from(e.dataTransfer.files ?? [])
          void uploadFiles(dropped, 'content')
        }}
      >
        <label className="pa-visually-hidden" htmlFor="pa-comic-source-text">输入故事文字或直接粘贴图文</label>
        <textarea
          id="pa-comic-source-text"
          className="pa-comic__textarea"
          value={textValue}
          onChange={(e) => onTextChange(e.target.value)}
          onPaste={(e) => void handlePaste(e)}
          placeholder="直接 Ctrl+V 粘贴故事文字、截图、网页图文，或拖拽图片到这里……（纯图片不填文字也可直接生成）"
        />

        <div className="pa-comic__source-toolbar">
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? [])
                e.target.value = ''
                void uploadFiles(picked, 'content')
              }}
            />
            <button
              type="button"
              className="pa-comic__btn pa-comic__btn--sm"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <UploadSimple size={15} aria-hidden="true" />
              {uploading ? '上传中…' : '上传图片'}
            </button>
            {(textValue.trim() || imageBlocks.length > 0) && (
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={clearAll}>
                <Trash size={14} aria-hidden="true" />清空
              </button>
            )}
          </div>
          <span className="pa-comic__muted">
            {textValue.trim().length} 字 · {imageBlocks.length}/{MAX_SOURCE_IMAGES} 张图
          </span>
        </div>
      </div>

      {remoteUrlsNotice.length > 0 && (
        <div className="pa-comic__alert" role="status">
          <span>
            <WarningCircle size={15} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />
            剪贴板含 {remoteUrlsNotice.length} 个远程图片链接，工作台不会擅自抓取外部地址。请右键复制图片本身或下载后点击「上传图片」。
          </span>
          <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => setRemoteUrlsNotice([])}>
            知道了
          </button>
        </div>
      )}

      {imageBlocks.length > 0 && (
        <div className="pa-comic__blocks" aria-label="已添加的素材图片列表">
          {imageBlocks.map((block, index) => (
            <div key={block.id} className="pa-comic__block-item">
              {block.assetId ? (
                <img className="pa-comic__block-thumb" src={assetUrl(block.assetId)} alt={block.name || `素材图 ${index + 1}`} />
              ) : (
                <div className="pa-comic__block-thumb" />
              )}
              <div className="pa-comic__block-meta">
                <strong>#{index + 1} {block.name || '粘贴图片'}</strong>
                <select
                  aria-label={`第 ${index + 1} 张图片用途`}
                  className="pa-comic__select"
                  value={block.purpose ?? 'content'}
                  onChange={(e) => updatePurpose(block.id, e.target.value as SourceImagePurpose)}
                >
                  {(Object.keys(PURPOSE_LABELS) as SourceImagePurpose[]).map((key) => (
                    <option key={key} value={key}>{PURPOSE_LABELS[key]}</option>
                  ))}
                </select>
              </div>
              <div className="pa-comic__block-actions">
                <button
                  type="button"
                  className="pa-comic__btn pa-comic__btn--sm"
                  aria-label="上移图片"
                  disabled={index === 0}
                  onClick={() => moveBlock(index, -1)}
                >
                  <ArrowUp size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="pa-comic__btn pa-comic__btn--sm"
                  aria-label="下移图片"
                  disabled={index === imageBlocks.length - 1}
                  onClick={() => moveBlock(index, 1)}
                >
                  <ArrowDown size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="pa-comic__btn pa-comic__btn--sm pa-comic__btn--danger"
                  aria-label="移除图片"
                  onClick={() => removeBlock(block.id)}
                >
                  <Trash size={13} aria-hidden="true" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {needsVisionNotice && (
        <div className="pa-comic__alert" role="status">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%' }}>
            <strong>当前未检测到支持视觉理解的多模态模型</strong>
            <span className="pa-comic__muted">
              工作台不会假装看懂纯图片；你可以去「引擎设置」选择支持视觉的模型，或在这里补充图片画面说明：
            </span>
            <input
              type="text"
              className="pa-comic__input"
              value={manualImageNotes}
              onChange={(e) => onManualImageNotesChange(e.target.value)}
              placeholder="可选：简述图片中的人物、文字或情节（填写后即可无需视觉模型继续生成）"
            />
          </div>
        </div>
      )}
    </section>
  )
}

function dataUrlToFile(dataUrl: string, fileName: string): File | null {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,(.+)$/i.exec(dataUrl)
  if (!match) return null
  try {
    const binary = atob(match[2])
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return new File([bytes], fileName, { type: match[1] })
  } catch {
    return null
  }
}
