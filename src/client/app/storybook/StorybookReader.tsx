import {
  ArrowsIn, ArrowsOut, BookOpen, CaretLeft, CaretRight,
  MagnifyingGlassPlus, Pause, Play, SpeakerHigh, X,
} from '@phosphor-icons/react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { buildSpreadPairs } from '../../../shared/storybook/layout'
import type {
  StorybookDetail, StorybookDisplayLanguage, StorybookLanguage,
  StorybookPageAudio, StorybookPageRecord, StorybookViewMode,
} from '../../../shared/storybook/types'
import * as api from '../hostClient/storybook'
import { StorybookLightbox, type StorybookLightboxItem } from './StorybookLightbox'

export function StorybookReader({ detail, onClose }: {
  detail: StorybookDetail
  onClose: () => void
}) {
  const ordered = useMemo(() => [...detail.pages].sort((a, b) => a.pageNo - b.pageNo), [detail.pages])
  const initialIndex = useMemo(() => {
    const savedNo = detail.readerProgress?.pageNo ?? 0
    const idx = ordered.findIndex((p) => p.pageNo === savedNo)
    return idx >= 0 ? idx : 0
  }, [detail.readerProgress?.pageNo, ordered])

  const [index, setIndex] = useState(initialIndex)
  const [mode, setMode] = useState<StorybookViewMode>(detail.readerProgress?.mode ?? 'single')
  const [language, setLanguage] = useState<StorybookDisplayLanguage>(detail.readerProgress?.language ?? 'zh-CN')
  const [autoPlayNext, setAutoPlayNext] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [audioError, setAudioError] = useState('')
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)

  const lightboxItems = useMemo<StorybookLightboxItem[]>(() => ordered
    .filter((p) => Boolean(p.imageAssetId))
    .map((p) => ({
      id: p.id,
      src: api.storybookAssetUrl(detail.book.id, p.imageAssetId!),
      label: p.pageNo === 0 ? `封面 · ${p.title}` : `第 ${p.pageNo} 页 · ${p.title}`,
      caption: p.text,
    })), [detail.book.id, ordered])

  const openLightboxForPage = (pageId: string) => {
    const idx = lightboxItems.findIndex((item) => item.id === pageId)
    if (idx >= 0) setLightboxIndex(idx)
  }

  const containerRef = useRef<HTMLDivElement>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const touchStartX = useRef<number | null>(null)
  const autoPlayNextRef = useRef(autoPlayNext)
  autoPlayNextRef.current = autoPlayNext
  const pendingAutoPlayRef = useRef(false)

  const translations = detail.translations ?? []
  const audioList = detail.audio ?? []
  const currentPage = ordered[index] ?? ordered[0] ?? null

  const getValidTranslation = useCallback((page: StorybookPageRecord) => {
    const tr = translations.find((t) => t.pageId === page.id && t.language === 'en-US')
    if (!tr || tr.status !== 'success' || tr.sourceTextRevision !== page.textRevision) return null
    return tr
  }, [translations])

  const getCurrentAudio = useCallback((page: StorybookPageRecord | null, lang: StorybookDisplayLanguage): StorybookPageAudio | null => {
    if (!page) return null
    const targetLang: StorybookLanguage = lang === 'en-US' ? 'en-US' : 'zh-CN'
    const expectedRev = targetLang === 'zh-CN'
      ? page.textRevision
      : (getValidTranslation(page)?.translationRevision ?? -1)
    if (expectedRev < 0) return null
    return audioList.find(
      (a) => a.pageId === page.id && a.language === targetLang && a.status === 'success' && a.audioAssetId && a.sourceTextRevision === expectedRev,
    ) ?? null
  }, [audioList, getValidTranslation])

  const currentAudio = getCurrentAudio(currentPage, language)

  const stopAudio = useCallback(() => {
    pendingAutoPlayRef.current = false
    const el = audioRef.current
    if (el) {
      try {
        el.pause()
        el.currentTime = 0
      } catch { /* ignore */ }
    }
    setPlaying(false)
  }, [])

  // Persist reading progress cleanly when page / mode / language changes.
  useEffect(() => {
    if (!currentPage) return
    void api.saveStorybookReaderProgress({
      bookId: detail.book.id,
      pageNo: currentPage.pageNo,
      language,
      mode,
    }).catch(() => { /* non-blocking progress persistence */ })
  }, [detail.book.id, currentPage, language, mode])

  // Preload adjacent page illustrations on demand.
  useEffect(() => {
    const imgs: HTMLImageElement[] = []
    for (const neighbor of [ordered[index - 1], ordered[index + 1]]) {
      if (neighbor?.imageAssetId) {
        const img = new Image()
        img.src = api.storybookAssetUrl(detail.book.id, neighbor.imageAssetId)
        imgs.push(img)
      }
    }
    return () => {
      for (const img of imgs) img.src = ''
    }
  }, [detail.book.id, index, ordered])

  // Release audio resources and fullscreen state on unmount.
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFsChange)
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange)
      const el = audioRef.current
      if (el) {
        try {
          el.pause()
          el.removeAttribute('src')
          el.load()
        } catch { /* ignore */ }
      }
    }
  }, [])

  const goTo = useCallback((nextIndex: number) => {
    const clamped = Math.max(0, Math.min(ordered.length - 1, nextIndex))
    if (clamped === index) return
    stopAudio()
    setAudioError('')
    setIndex(clamped)
  }, [index, ordered.length, stopAudio])

  const stepPage = useCallback((delta: -1 | 1) => {
    if (mode === 'spread') {
      const step = index === 0 && delta > 0 ? 1 : delta * 2
      goTo(index + step)
    } else {
      goTo(index + delta)
    }
  }, [goTo, index, mode])

  const togglePlay = useCallback(async () => {
    const el = audioRef.current
    if (!el || !currentAudio?.audioAssetId) return
    setAudioError('')
    if (playing) {
      el.pause()
      setPlaying(false)
      return
    }
    try {
      await el.play()
      setPlaying(true)
    } catch {
      setPlaying(false)
      setAudioError('音频无法播放，请重试或重新生成本页语音。')
    }
  }, [currentAudio, playing])

  // Keyboard shortcuts (never hijack form controls).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (document.activeElement?.tagName ?? '').toUpperCase()
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === 'ArrowLeft') { e.preventDefault(); stepPage(-1) }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepPage(1) }
      else if (e.key === 'Home') { e.preventDefault(); goTo(0) }
      else if (e.key === 'End') { e.preventDefault(); goTo(ordered.length - 1) }
      else if (e.key === 'Escape') { e.preventDefault(); onClose() }
      else if (e.key === ' ' && tag !== 'BUTTON') {
        e.preventDefault()
        void togglePlay()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goTo, onClose, ordered.length, stepPage, togglePlay])

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await containerRef.current?.requestFullscreen()
      } else {
        await document.exitFullscreen()
      }
    } catch { /* fullscreen optional */ }
  }

  const spreads = useMemo(() => buildSpreadPairs(ordered), [ordered])
  const currentSpread = currentPage
    ? spreads.find((s) => s.left?.id === currentPage.id || s.right?.id === currentPage.id) ?? spreads[0]
    : null

  const selectAndSpeakPage = (targetPageId: string) => {
    const targetIdx = ordered.findIndex((item) => item.id === targetPageId)
    if (targetIdx < 0) return
    const targetAudio = getCurrentAudio(ordered[targetIdx], language)
    if (!targetAudio?.audioAssetId) {
      stopAudio()
      setIndex(targetIdx)
      setAudioError(`${ordered[targetIdx].pageNo === 0 ? '封面' : `第 ${ordered[targetIdx].pageNo} 页`}暂无匹配音频。`)
      return
    }
    setAudioError('')
    if (targetIdx === index) {
      void togglePlay()
      return
    }
    stopAudio()
    pendingAutoPlayRef.current = true
    setIndex(targetIdx)
  }

  const renderReaderPage = (p: StorybookPageRecord) => {
    const tr = getValidTranslation(p)
    const showEn = language === 'en-US' || language === 'bilingual'
    const showZh = language === 'zh-CN' || language === 'bilingual'
    const isActiveAudioPage = currentPage?.id === p.id
    const pageHasAudio = Boolean(getCurrentAudio(p, language)?.audioAssetId)
    return (
      <article
        key={p.id}
        className="pa-sb-reader-page"
        data-active-audio={mode === 'spread' && isActiveAudioPage ? 'true' : undefined}
        aria-label={p.pageNo === 0 ? '封面' : `第 ${p.pageNo} 页`}
      >
        <div className="pa-sb-reader-art">
          {p.imageAssetId ? (
            <button
              type="button"
              className="pa-sb-zoom-wrap"
              aria-label={`查看大图：${p.pageNo === 0 ? '封面' : `第 ${p.pageNo} 页`}`}
              onClick={() => openLightboxForPage(p.id)}
            >
              <img src={api.storybookAssetUrl(detail.book.id, p.imageAssetId)} alt={p.title} />
              <span className="pa-sb-zoom-badge">
                <MagnifyingGlassPlus size={14} aria-hidden="true" />查看大图
              </span>
            </button>
          ) : (
            <div className="pa-sb-placeholder"><BookOpen size={44} aria-hidden="true" /><span>本页插画尚未生成</span></div>
          )}
        </div>
        <div className="pa-sb-reader-copy">
          {showZh && (
            <>
              <h3>{p.title}</h3>
              <p>{p.text}</p>
            </>
          )}
          {showEn && (
            tr ? (
              <div className="pa-sb-reader-en">
                <h4>{tr.title}</h4>
                <p>{tr.text}</p>
              </div>
            ) : (
              <p className="pa-sb-hint">本页尚无与当前正文匹配的英文译文。</p>
            )
          )}
          <div className="pa-sb-reader-page-foot">
            <small>{p.pageNo === 0 ? '封面' : String(p.pageNo).padStart(2, '0')}</small>
            {mode === 'spread' && pageHasAudio && (
              <button
                type="button"
                className="pa-secondary-button"
                onClick={() => selectAndSpeakPage(p.id)}
              >
                <SpeakerHigh size={14} aria-hidden="true" />
                {isActiveAudioPage && playing ? '暂停此页' : '朗读此页'}
              </button>
            )}
          </div>
        </div>
      </article>
    )
  }

  const audioSrc = currentAudio?.audioAssetId ? api.storybookAssetUrl(detail.book.id, currentAudio.audioAssetId) : undefined

  return (
    <div
      ref={containerRef}
      className="pa-sb-reader-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="童话书有声翻页阅读器"
      onTouchStart={(e) => { touchStartX.current = e.touches[0]?.clientX ?? null }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null) return
        const dx = (e.changedTouches[0]?.clientX ?? 0) - touchStartX.current
        touchStartX.current = null
        if (dx > 45) stepPage(-1)
        else if (dx < -45) stepPage(1)
      }}
    >
      <header className="pa-sb-reader-top">
        <div>
          <strong>{detail.book.title || `${detail.book.settings.protagonistName}的童话书`}</strong>
          <span> · {currentPage ? (currentPage.pageNo === 0 ? '封面' : `第 ${currentPage.pageNo} 页`) : ''} ({index + 1} / {ordered.length})</span>
        </div>
        <div className="pa-sb-actions">
          <select
            aria-label="阅读语言"
            value={language}
            onChange={(e) => { stopAudio(); setLanguage(e.target.value as StorybookDisplayLanguage) }}
          >
            <option value="zh-CN">简体中文</option>
            <option value="en-US">English</option>
            <option value="bilingual">中英双语</option>
          </select>
          <button
            type="button"
            className="pa-secondary-button"
            aria-pressed={mode === 'spread'}
            onClick={() => setMode((m) => (m === 'spread' ? 'single' : 'spread'))}
          >
            {mode === 'spread' ? '单页阅读' : '双页对页'}
          </button>
          <button type="button" className="pa-secondary-button" onClick={() => void toggleFullscreen()} aria-label={isFullscreen ? '退出全屏' : '全屏阅读'}>
            {isFullscreen ? <ArrowsIn size={16} aria-hidden="true" /> : <ArrowsOut size={16} aria-hidden="true" />}
            {isFullscreen ? '退出全屏' : '全屏'}
          </button>
          <button type="button" className="pa-secondary-button" onClick={() => { stopAudio(); onClose() }}>
            <X size={16} aria-hidden="true" />退出阅读
          </button>
        </div>
      </header>

      <main className="pa-sb-reader-stage">
        {currentPage ? (
          mode === 'spread' && currentSpread && !currentSpread.isCover ? (
            <div className="pa-sb-reader-spread" key={`spread-${currentSpread.index}`}>
              {currentSpread.left ? renderReaderPage(currentSpread.left) : <div className="pa-sb-reader-page pa-sb-paper-blank" />}
              {currentSpread.right ? renderReaderPage(currentSpread.right) : <div className="pa-sb-reader-page pa-sb-paper-blank" />}
            </div>
          ) : (
            <div className="pa-sb-reader-single" key={currentPage.id}>
              {renderReaderPage(currentPage)}
            </div>
          )
        ) : (
          <p>暂无页面可阅读。</p>
        )}
      </main>

      <footer className="pa-sb-reader-bottom">
        <div className="pa-sb-actions">
          <button type="button" className="pa-secondary-button" disabled={index <= 0} onClick={() => stepPage(-1)}>
            <CaretLeft size={18} aria-hidden="true" />上一页
          </button>
          <button type="button" className="pa-secondary-button" disabled={index >= ordered.length - 1} onClick={() => stepPage(1)}>
            下一页<CaretRight size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="pa-sb-reader-audio">
          <SpeakerHigh size={18} aria-hidden="true" />
          {currentPage && (
            <span className="pa-sb-hint">
              当前音频：{currentPage.pageNo === 0 ? '封面' : `第 ${currentPage.pageNo} 页`}《{currentPage.title}》
            </span>
          )}
          {audioSrc ? (
            <>
              <button type="button" className="pa-primary-button" onClick={() => void togglePlay()}>
                {playing ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
                {playing ? '暂停朗读' : '朗读本页'}
              </button>
              <label className="pa-sb-inline-check">
                <input type="checkbox" checked={autoPlayNext} onChange={(e) => setAutoPlayNext(e.target.checked)} />
                <span>播完自动翻页连播</span>
              </label>
              <audio
                ref={audioRef}
                key={audioSrc}
                src={audioSrc}
                controls
                preload="auto"
                onCanPlay={() => {
                  if (!pendingAutoPlayRef.current) return
                  pendingAutoPlayRef.current = false
                  const el = audioRef.current
                  if (!el) return
                  el.play().then(() => setPlaying(true)).catch(() => {
                    setPlaying(false)
                    setAudioError('自动连播被浏览器拦截或播放失败，请手动点击朗读。')
                  })
                }}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onError={() => {
                  pendingAutoPlayRef.current = false
                  setPlaying(false)
                  setAudioError('音频加载失败，已暂停连播，请重试或重新生成本页语音。')
                }}
                onEnded={() => {
                  setPlaying(false)
                  if (!autoPlayNextRef.current || index >= ordered.length - 1) return
                  const nextIdx = index + 1
                  const nextPage = ordered[nextIdx]
                  const nextAudio = getCurrentAudio(nextPage, language)
                  if (!nextAudio?.audioAssetId) {
                    setIndex(nextIdx)
                    setAudioError(`第 ${nextPage.pageNo} 页暂无匹配音频，已停止连播。`)
                    return
                  }
                  pendingAutoPlayRef.current = true
                  setIndex(nextIdx)
                }}
              />
            </>
          ) : (
            <span className="pa-sb-hint">本页尚无与当前版本匹配的{language === 'en-US' ? '英文' : '中文'}朗读音频（旧版音频不会冒充当前版本）。</span>
          )}
          {audioError && <span className="pa-sb-error" role="alert">{audioError}</span>}
        </div>
      </footer>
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
