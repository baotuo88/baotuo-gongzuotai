import {
  Copy,
  DownloadSimple,
  MagnifyingGlass,
  Palette,
  PencilSimple,
  Star,
  Trash,
  UploadSimple,
} from '@phosphor-icons/react'
import { useEffect, useMemo, useState } from 'react'
import { assetUrl, comicBuiltinStyleCoverUrl, comicStyleExportUrl } from '../hostClient'
import type { ComicStyleDefinition, ComicStyleSelection } from './types'

function BuiltinStyleCover({ style }: { style: ComicStyleDefinition }) {
  const [fallback, setFallback] = useState(false)
  useEffect(() => { setFallback(false) }, [style.id])

  if (!fallback) {
    return (
      <img
        src={comicBuiltinStyleCoverUrl(style.id)}
        alt={`${style.name} 画风示例`}
        loading="lazy"
        onError={() => setFallback(true)}
      />
    )
  }

  return style.previewSvg ? <img src={style.previewSvg} alt={`${style.name} 画风示意`} /> : null
}

export function ComicStylePicker({
  builtinStyles,
  savedStyles,
  selection,
  onSelect,
  onDuplicate,
  onToggleFavorite,
  onDeleteSaved,
  onEditSaved,
  onOpenImport,
  customEditorSlot,
}: {
  builtinStyles: ComicStyleDefinition[]
  savedStyles: ComicStyleDefinition[]
  selection: ComicStyleSelection
  onSelect: (next: ComicStyleSelection) => void
  onDuplicate: (style: ComicStyleDefinition) => void
  onToggleFavorite: (style: ComicStyleDefinition) => void
  onDeleteSaved: (style: ComicStyleDefinition) => void
  onEditSaved: (style: ComicStyleDefinition) => void
  onOpenImport: () => void
  customEditorSlot: React.ReactNode
}) {
  const [tab, setTab] = useState<'builtin' | 'saved' | 'custom'>(selection.mode)
  const [search, setSearch] = useState('')

  const switchTab = (nextTab: 'builtin' | 'saved' | 'custom') => {
    setTab(nextTab)
    if (nextTab === 'custom' && selection.mode !== 'custom') {
      onSelect({ ...selection, mode: 'custom' })
    } else if (nextTab === 'builtin' && selection.mode !== 'builtin') {
      onSelect({ mode: 'builtin', styleId: builtinStyles[0]?.id })
    } else if (nextTab === 'saved' && savedStyles.length > 0 && selection.mode !== 'saved') {
      onSelect({ mode: 'saved', styleId: savedStyles[0].id })
    }
  }

  const filteredBuiltin = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return builtinStyles
    return builtinStyles.filter((s) => `${s.name} ${s.category} ${s.description}`.toLowerCase().includes(q))
  }, [builtinStyles, search])

  const filteredSaved = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return savedStyles
    return savedStyles.filter((s) => `${s.name} ${s.category} ${s.description}`.toLowerCase().includes(q))
  }, [savedStyles, search])

  return (
    <section className="pa-comic__card" aria-label="画风选择">
      <div className="pa-comic__card-head">
        <h2><Palette size={17} weight="duotone" aria-hidden="true" />画风</h2>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={onOpenImport}>
            <UploadSimple size={14} aria-hidden="true" />导入 / 模板
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <div className="pa-comic__tabs" role="tablist" aria-label="画风来源">
          <button type="button" role="tab" className="pa-comic__tab" aria-selected={tab === 'builtin'} data-active={tab === 'builtin'} onClick={() => switchTab('builtin')}>
            内置 ({builtinStyles.length})
          </button>
          <button type="button" role="tab" className="pa-comic__tab" aria-selected={tab === 'saved'} data-active={tab === 'saved'} onClick={() => switchTab('saved')}>
            我的 ({savedStyles.length})
          </button>
          <button type="button" role="tab" className="pa-comic__tab" aria-selected={tab === 'custom'} data-active={tab === 'custom'} onClick={() => switchTab('custom')}>
            自定义
          </button>
        </div>

        {tab !== 'custom' && (
          <label style={{ position: 'relative', flex: '1 1 130px', maxWidth: 190 }}>
            <span className="pa-visually-hidden">搜索画风</span>
            <MagnifyingGlass size={14} aria-hidden="true" style={{ position: 'absolute', left: 9, top: 11, color: 'var(--pa-quiet)' }} />
            <input
              type="search"
              className="pa-comic__input"
              style={{ width: '100%', paddingLeft: 28 }}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索画风"
            />
          </label>
        )}
      </div>

      {tab === 'builtin' && (
        <div className="pa-comic__style-grid">
          {filteredBuiltin.map((style) => {
            const selected = selection.mode === 'builtin' && selection.styleId === style.id
            return (
              <div
                key={style.id}
                className="pa-comic__style-card"
                data-selected={selected}
                role="button"
                tabIndex={0}
                onClick={() => onSelect({ mode: 'builtin', styleId: style.id })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelect({ mode: 'builtin', styleId: style.id })
                  }
                }}
              >
                <BuiltinStyleCover style={style} />
                <strong>{style.name}</strong>
                <small>{style.category}</small>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 2 }}>
                  <button
                    type="button"
                    className="pa-comic__btn pa-comic__btn--sm"
                    style={{ minHeight: 26, padding: '0 6px', fontSize: 11 }}
                    title="复制为我的风格以自定义编辑"
                    onClick={(e) => { e.stopPropagation(); onDuplicate(style) }}
                  >
                    <Copy size={11} aria-hidden="true" />复制
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {tab === 'saved' && (
        filteredSaved.length === 0 ? (
          <div className="pa-comic__empty" style={{ padding: '24px 12px' }}>
            <p className="pa-comic__muted" style={{ margin: 0 }}>
              还没有「我的风格」。可以复制内置画风、在「自定义」中一键保存，或点击右上角「导入 / 模板」导入 MD/TXT/JSON/ZIP。
            </p>
          </div>
        ) : (
          <div className="pa-comic__style-grid">
            {filteredSaved.map((style) => {
              const selected = selection.mode === 'saved' && selection.styleId === style.id
              const thumbSrc = style.previewAssetId
                ? assetUrl(style.previewAssetId)
                : style.referenceAssetIds?.[0]
                  ? assetUrl(style.referenceAssetIds[0])
                  : undefined
              return (
                <div
                  key={style.id}
                  className="pa-comic__style-card"
                  data-selected={selected}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelect({ mode: 'saved', styleId: style.id })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelect({ mode: 'saved', styleId: style.id })
                    }
                  }}
                >
                  {thumbSrc ? (
                    <img src={thumbSrc} alt={`${style.name} 预览`} />
                  ) : (
                    <div style={{ aspectRatio: '16/10', borderRadius: 6, background: 'var(--pa-panel-soft)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, color: 'var(--pa-gold-light)', fontWeight: 700 }}>
                      {style.name.slice(0, 6)}
                    </div>
                  )}
                  <strong>{style.name}</strong>
                  <small>{style.description || style.category}</small>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }} onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className="pa-comic__btn pa-comic__btn--sm"
                      style={{ minHeight: 26, padding: '0 6px' }}
                      aria-label={style.isFavorite ? '取消收藏' : '收藏'}
                      onClick={() => onToggleFavorite(style)}
                    >
                      <Star size={12} weight={style.isFavorite ? 'fill' : 'regular'} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="pa-comic__btn pa-comic__btn--sm"
                      style={{ minHeight: 26, padding: '0 6px' }}
                      aria-label="编辑风格"
                      onClick={() => onEditSaved(style)}
                    >
                      <PencilSimple size={12} aria-hidden="true" />
                    </button>
                    <a
                      className="pa-comic__btn pa-comic__btn--sm"
                      style={{ minHeight: 26, padding: '0 6px', textDecoration: 'none' }}
                      href={comicStyleExportUrl(style.id)}
                      download
                      aria-label="导出风格包"
                    >
                      <DownloadSimple size={12} aria-hidden="true" />
                    </a>
                    <button
                      type="button"
                      className="pa-comic__btn pa-comic__btn--sm pa-comic__btn--danger"
                      style={{ minHeight: 26, padding: '0 6px' }}
                      aria-label="删除风格"
                      onClick={() => onDeleteSaved(style)}
                    >
                      <Trash size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )
      )}

      {tab === 'custom' && customEditorSlot}
    </section>
  )
}
