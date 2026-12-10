import { ArrowSquareOut, CaretLeft, CaretRight, X } from '@phosphor-icons/react'
import { useCallback, useEffect, useState } from 'react'

export interface StorybookLightboxItem {
  id: string
  src: string
  label: string
  caption?: string
}

export function stepLightboxIndex(current: number, delta: -1 | 1, total: number): number {
  if (total <= 0) return 0
  return ((current + delta) % total + total) % total
}

/**
 * 童话书全屏大图预览器：支持点击查看大图、键盘左右方向键（←/→）与按钮切换上下图、Esc 或遮罩点击退出。
 * 捕获阶段拦截方向键与 Esc，防止叠在阅读器或弹窗之上时误触发底层快捷键。
 */
export function StorybookLightbox({ items, initialIndex = 0, onClose }: {
  items: StorybookLightboxItem[]
  initialIndex?: number
  onClose: () => void
}) {
  const safeInitial = items.length > 0 ? Math.min(Math.max(0, initialIndex), items.length - 1) : 0
  const [cursor, setCursor] = useState(safeInitial)

  useEffect(() => {
    setCursor(items.length > 0 ? Math.min(Math.max(0, initialIndex), items.length - 1) : 0)
  }, [initialIndex, items.length])

  const go = useCallback((delta: -1 | 1) => {
    setCursor((prev) => stepLightboxIndex(prev, delta, items.length))
  }, [items.length])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        onClose()
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        if (items.length > 1) go(-1)
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        if (items.length > 1) go(1)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [go, items.length, onClose])

  const current = items[cursor] ?? null
  if (!current) return null

  return (
    <div
      className="pa-sb-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`大图预览：${current.label}`}
      onClick={onClose}
    >
      <header className="pa-sb-lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <div className="pa-sb-lightbox-meta">
          <strong>{current.label}</strong>
          <span>{cursor + 1} / {items.length}</span>
        </div>
        <div className="pa-sb-actions">
          <a
            className="pa-secondary-button"
            href={current.src}
            target="_blank"
            rel="noreferrer"
          >
            <ArrowSquareOut size={16} aria-hidden="true" />新窗口打开原图
          </a>
          <button type="button" className="pa-secondary-button" onClick={onClose} aria-label="关闭大图预览">
            <X size={18} aria-hidden="true" />关闭
          </button>
        </div>
      </header>

      <div className="pa-sb-lightbox-stage">
        {items.length > 1 && (
          <button
            type="button"
            className="pa-sb-lightbox-arrow pa-sb-lightbox-prev"
            aria-label="上一张图"
            title="上一张（←）"
            onClick={(e) => { e.stopPropagation(); go(-1) }}
          >
            <CaretLeft size={28} weight="bold" aria-hidden="true" />
          </button>
        )}
        <figure className="pa-sb-lightbox-figure" onClick={(e) => e.stopPropagation()}>
          <img src={current.src} alt={current.caption || current.label} />
          {current.caption && <figcaption>{current.caption}</figcaption>}
        </figure>
        {items.length > 1 && (
          <button
            type="button"
            className="pa-sb-lightbox-arrow pa-sb-lightbox-next"
            aria-label="下一张图"
            title="下一张（→）"
            onClick={(e) => { e.stopPropagation(); go(1) }}
          >
            <CaretRight size={28} weight="bold" aria-hidden="true" />
          </button>
        )}
      </div>

      <footer className="pa-sb-lightbox-footer" onClick={(e) => e.stopPropagation()}>
        {items.length > 1 ? (
          <>
            <button type="button" className="pa-secondary-button" onClick={() => go(-1)}>
              <CaretLeft size={18} aria-hidden="true" />上一张
            </button>
            <span className="pa-sb-hint">支持键盘 ← / → 方向键切换，Esc 退出</span>
            <button type="button" className="pa-secondary-button" onClick={() => go(1)}>
              下一张<CaretRight size={18} aria-hidden="true" />
            </button>
          </>
        ) : (
          <span className="pa-sb-hint">按 Esc 或点击空白区域关闭大图预览</span>
        )}
      </footer>
    </div>
  )
}
