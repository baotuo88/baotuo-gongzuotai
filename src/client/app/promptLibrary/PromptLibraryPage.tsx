import { ArrowSquareOut, Copy, MagnifyingGlass, Sparkle, X } from '@phosphor-icons/react'
import { useEffect, useMemo, useState } from 'react'
import { PageIntro, EmptyState, type ToastState } from '../primitives'
import { createDatasetLoader } from '../datasetLoader'
import { useDataset } from '../useDataset'
import {
  buildCatalog,
  copyPromptText,
  filterCatalog,
  gptCategories,
  imageCandidates,
  promptPresetOf,
  type CatalogEntry,
  type PromptCollection,
  type PromptPreset,
  type RawPromptDataset,
} from './catalog'
import manifestRaw from './datasets/manifest.json'
import type { DatasetManifest } from './catalog'

const manifest = manifestRaw as unknown as DatasetManifest
const datasetLoader = createDatasetLoader<PromptCollection, RawPromptDataset>({
  prompts: async () => (await import('./datasets/prompts.data')).default,
  'gpt-image-2': async () => (await import('./datasets/gpt-image-2.data')).default,
})
const COUNTS = { prompts: manifest.prompts.count, 'gpt-image-2': manifest.gptImage2.count }
const TOTAL_COUNT = COUNTS.prompts + COUNTS['gpt-image-2']

const PAGE_SIZE = 60
/** 提示词配图（相对路径）解析的远程站点基址；加载失败时卡片降级为纯文字。 */
export const PROMPT_IMAGE_BASE = 'https://paipiange.com'

const COLLECTION_LABELS: Record<'all' | PromptCollection, string> = {
  all: '全部',
  prompts: '经典提示词',
  'gpt-image-2': 'GPT-Image-2 案例',
}

function PromptThumb({ entry }: { entry: CatalogEntry }) {
  const urls = useMemo(() => imageCandidates(entry.images, PROMPT_IMAGE_BASE), [entry])
  const [index, setIndex] = useState(0)
  if (index >= urls.length) return <div className="pa-promptlib-card__thumb" data-empty aria-hidden="true" />
  const url = urls[index]
  return (
    <img
      className="pa-promptlib-card__thumb"
      src={url}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setIndex((current) => current + 1)}
    />
  )
}

function sourceUrl(entry: CatalogEntry): string | null {
  const url = entry.source?.url
  if (!url || !/^https?:\/\//i.test(url)) return null
  return url
}

export function PromptLibraryPage({ onToast, onUsePrompt }: {
  onToast: (message: string, tone?: ToastState['tone']) => void
  onUsePrompt: (preset: PromptPreset) => void
}) {
  const [collection, setCollection] = useState<'all' | PromptCollection>('all')
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const [visible, setVisible] = useState(PAGE_SIZE)
  const [selected, setSelected] = useState<CatalogEntry | null>(null)
  const [failedDetailImages, setFailedDetailImages] = useState<Set<number>>(() => new Set())

  const prompts = useDataset(datasetLoader, 'prompts', collection !== 'gpt-image-2')
  const gptImage2 = useDataset(datasetLoader, 'gpt-image-2', collection !== 'prompts')
  const promptsData = prompts.status === 'ready' ? prompts.data : undefined
  const gptImage2Data = gptImage2.status === 'ready' ? gptImage2.data : undefined
  const requiredStates = collection === 'all' ? [prompts, gptImage2] : collection === 'prompts' ? [prompts] : [gptImage2]
  const loadFailed = requiredStates.some((state) => state.status === 'error')
  const isLoading = !loadFailed && requiredStates.some((state) => state.status === 'idle' || state.status === 'loading')
  const retryLoading = () => {
    if (collection !== 'gpt-image-2') void datasetLoader.load('prompts')
    if (collection !== 'prompts') void datasetLoader.load('gpt-image-2')
  }

  const catalog = useMemo(() => buildCatalog(promptsData, gptImage2Data), [promptsData, gptImage2Data])
  const categories = useMemo(() => gptCategories(catalog), [catalog])
  const filtered = useMemo(
    () => filterCatalog(catalog, { query, collection, category }),
    [catalog, query, collection, category],
  )

  useEffect(() => {
    setVisible(PAGE_SIZE)
  }, [query, collection, category])

  useEffect(() => {
    if (!selected) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelected(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selected])

  async function handleSelect(entry: CatalogEntry) {
    setFailedDetailImages(new Set())
    setSelected(entry)
  }

  async function handleCopy(entry: CatalogEntry) {
    try {
      await copyPromptText(promptPresetOf(entry).text)
      onToast('提示词已复制到剪贴板', 'success')
    } catch {
      onToast('复制失败，请手动选择文本复制', 'warning')
    }
  }

  const syncLabel = manifest.source.kind === 'local' ? `本地仓库 ${manifest.source.path ?? ''}` : String(manifest.source.url ?? '')
  const syncDate = manifest.generatedAt.slice(0, 10)

  return (
    <div className="pa-page">
      <PageIntro
        title="提示词库"
        description={`精选图片生成提示词与 GPT-Image-2 案例，浏览、复制或一键带入图像工作台。数据同步自 ${syncLabel} · ${syncDate} · 共 ${TOTAL_COUNT} 条。`}
      />

      <section className="pa-panel pa-promptlib-panel" aria-busy={isLoading}>
        <div className="pa-promptlib-toolbar">
          <div className="pa-promptlib-tabs" role="tablist" aria-label="提示词数据集切换">
            {(['all', 'prompts', 'gpt-image-2'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={collection === tab}
                data-active={collection === tab}
                className="pa-promptlib-tab"
                onClick={() => { setCollection(tab); setCategory('') }}
              >
                {COLLECTION_LABELS[tab]}
                <span>{tab === 'all' ? TOTAL_COUNT : COUNTS[tab]}</span>
              </button>
            ))}
          </div>
          <div className="pa-promptlib-search" role="search">
            <MagnifyingGlass aria-hidden="true" size={17} />
            <label className="pa-visually-hidden" htmlFor="pa-promptlib-search">搜索提示词</label>
            <input
              id="pa-promptlib-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索标题或提示词内容"
            />
          </div>
        </div>

        {collection === 'gpt-image-2' && (
          <div className="pa-promptlib-chips" role="group" aria-label="案例分类筛选">
            <button type="button" className="pa-promptlib-chip" data-active={!category} onClick={() => setCategory('')}>全部</button>
            {categories.map((item) => (
              <button
                key={item.label}
                type="button"
                className="pa-promptlib-chip"
                data-active={category === item.label}
                onClick={() => setCategory(item.label)}
              >
                {item.label} <span>{item.count}</span>
              </button>
            ))}
          </div>
        )}

        <p className="pa-promptlib-count" role="status" aria-live="polite">
          {loadFailed ? '提示词数据加载失败' : isLoading ? '正在加载提示词…' : `共 ${filtered.length} 条结果`}
        </p>

        {loadFailed ? (
          <EmptyState title="提示词暂时无法载入" description="请检查网络后重试，也可以切换到其他数据集浏览。" action="重试加载" onAction={retryLoading} />
        ) : isLoading ? (
          <div className="pa-empty-state">正在载入提示词，请稍候…</div>
        ) : filtered.length === 0 ? (
          <EmptyState title="没有匹配的提示词" description="换个关键词或分类试试" action="清空筛选" onAction={() => { setQuery(''); setCategory('') }} />
        ) : (
          <>
            <div className="pa-promptlib-grid">
              {filtered.slice(0, visible).map((entry) => (
                <button key={entry.key} type="button" className="pa-promptlib-card" onClick={() => void handleSelect(entry)}>
                  <PromptThumb entry={entry} />
                  <span className="pa-promptlib-card__copy">
                    <span className="pa-promptlib-card__meta">
                      <span className="pa-promptlib-badge">{entry.model || COLLECTION_LABELS[entry.collection]}</span>
                      {entry.category && <span className="pa-promptlib-badge" data-soft>{entry.category}</span>}
                    </span>
                    <strong>{entry.title}</strong>
                  </span>
                </button>
              ))}
            </div>
            {filtered.length > visible && (
              <button type="button" className="pa-secondary-button pa-promptlib-more" onClick={() => setVisible((current) => current + PAGE_SIZE)}>
                加载更多（还有 {filtered.length - visible} 条）
              </button>
            )}
          </>
        )}
      </section>

      {selected && (
        <div
          className="pa-modal-backdrop"
          onClick={(event) => { if (event.target === event.currentTarget) setSelected(null) }}
        >
          <div className="pa-modal pa-promptlib-modal" role="dialog" aria-modal="true" aria-labelledby="pa-promptlib-detail-title">
            <div className="pa-modal__head">
              <h3 id="pa-promptlib-detail-title">{selected.title}</h3>
              <button type="button" className="pa-icon-button" aria-label="关闭详情" onClick={() => setSelected(null)}>
                <X aria-hidden="true" size={20} />
              </button>
            </div>
            <div className="pa-modal__body">
              <div className="pa-promptlib-detail__meta">
                <span className="pa-promptlib-badge">{selected.model || COLLECTION_LABELS[selected.collection]}</span>
                {selected.category && <span className="pa-promptlib-badge" data-soft>{selected.category}</span>}
                {sourceUrl(selected) && (
                  <a className="pa-promptlib-detail__source" href={sourceUrl(selected)!} target="_blank" rel="noopener noreferrer">
                    出处：{selected.source?.name || '查看原文'} <ArrowSquareOut aria-hidden="true" size={14} />
                  </a>
                )}
              </div>
              {selected.images.length > 0 && (
                <div className="pa-promptlib-detail__images" aria-label="提示词配图">
                  {selected.images.slice(0, 4).map((image, index) => (
                    failedDetailImages.has(index) ? null : (
                      <img
                        key={index}
                        src={imageCandidates([image], PROMPT_IMAGE_BASE)[0] ?? ''}
                        alt={`配图 ${index + 1}`}
                        loading="lazy"
                        decoding="async"
                        onError={() => setFailedDetailImages((prev) => new Set(prev).add(index))}
                      />
                    )
                  ))}
                </div>
              )}
              {selected.promptTexts.map((text, index) => (
                <div key={index} className="pa-promptlib-detail__prompt">
                  <div className="pa-promptlib-detail__prompt-label">提示词 {selected.promptTexts.length > 1 ? index + 1 : ''}</div>
                  <pre>{text}</pre>
                </div>
              ))}
            </div>
            <div className="pa-modal__footer">
              <button type="button" className="pa-secondary-button" onClick={() => void handleCopy(selected)}>
                <Copy aria-hidden="true" size={16} />复制提示词
              </button>
              <button type="button" className="pa-primary-button" onClick={() => { setSelected(null); onUsePrompt(promptPresetOf(selected)) }}>
                <Sparkle aria-hidden="true" size={16} weight="fill" />去图像工作台创作
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
