import { ArrowSquareOut, GithubLogo, Globe, MagnifyingGlass, WarningCircle, X } from '@phosphor-icons/react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { renderMarkdown } from '../markdown'
import { EmptyState, PageIntro, type ToastState } from '../primitives'
import { createDatasetLoader } from '../datasetLoader'
import { useDataset } from '../useDataset'
import {
  TAB_LABELS,
  categoryOptions,
  displayTitle,
  filterItems,
  isSafeExternalUrl,
  sourceUrlOf,
  type DatasetManifest,
  type RawSoftwareItem,
  type RawToolWelfareItem,
  type RawWebsiteItem,
  type RawWelfareItem,
  type ToolTab,
} from './catalog'
import manifestRaw from './datasets/manifest.json'

const manifest = manifestRaw as unknown as DatasetManifest

const TAB_ORDER: ToolTab[] = ['software', 'websites', 'welfare']

const datasetLoader = createDatasetLoader<ToolTab, RawToolWelfareItem[]>({
  software: async () => (await import('./datasets/software.data')).default,
  websites: async () => (await import('./datasets/websites.data')).default,
  welfare: async () => (await import('./datasets/welfare.data')).default,
})
const EMPTY_DATASET: RawToolWelfareItem[] = []

const SEARCH_PLACEHOLDERS: Record<ToolTab, string> = {
  software: '搜索工具名称、描述或标签',
  websites: '搜索网站名称、描述或分类',
  welfare: '搜索福利名称、描述或分类',
}

const PAGE_SIZE = 60

type Selection =
  | { tab: 'software'; item: RawSoftwareItem }
  | { tab: 'websites'; item: RawWebsiteItem }
  | { tab: 'welfare'; item: RawWelfareItem }

function MarkdownBlock({ source }: { source: string }) {
  return <div className="pa-toolwelfare-markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(source) }} />
}

function Badge({ children, soft = false }: { children: ReactNode; soft?: boolean }) {
  return <span className="pa-toolwelfare-badge" data-soft={soft}>{children}</span>
}

function SoftwareCard({ item, onOpen }: { item: RawSoftwareItem; onOpen: () => void }) {
  return (
    <button type="button" className="pa-toolwelfare-card" onClick={onOpen}>
      <span className="pa-toolwelfare-card__meta">
        {typeof item.tags?.[0] === 'string' && <Badge>{item.tags[0]}</Badge>}
        {item.github && <Badge soft>开源</Badge>}
      </span>
      <strong>{displayTitle(item)}</strong>
      <span className="pa-toolwelfare-card__desc">{item.description}</span>
    </button>
  )
}

function WebsiteCard({ item, onOpen }: { item: RawWebsiteItem; onOpen: () => void }) {
  return (
    <button type="button" className="pa-toolwelfare-card" onClick={onOpen}>
      <span className="pa-toolwelfare-card__meta">
        {item.categoryLabel && <Badge>{item.categoryLabel}</Badge>}
        {item.tags?.slice(0, 2).map((tag) => <Badge key={tag} soft>{tag}</Badge>)}
      </span>
      <strong>{displayTitle(item)}</strong>
      <span className="pa-toolwelfare-card__desc">{item.description}</span>
    </button>
  )
}

function WelfareCard({ item, onOpen }: { item: RawWelfareItem; onOpen: () => void }) {
  return (
    <button type="button" className="pa-toolwelfare-card" onClick={onOpen}>
      <span className="pa-toolwelfare-card__meta">
        {item.categoryLabel && <Badge>{item.categoryLabel}</Badge>}
        {item.value && <Badge>到手 {item.value}</Badge>}
      </span>
      <strong>{displayTitle(item)}</strong>
      <span className="pa-toolwelfare-card__desc">{item.description}</span>
      <span className="pa-toolwelfare-card__foot">
        {item.level && <span>门槛：{item.level}</span>}
        {item.deadline && <span>时效：{item.deadline}</span>}
      </span>
    </button>
  )
}

function Card({ tab, item, onOpen }: { tab: ToolTab; item: RawToolWelfareItem; onOpen: () => void }) {
  if (tab === 'software') return <SoftwareCard item={item as RawSoftwareItem} onOpen={onOpen} />
  if (tab === 'websites') return <WebsiteCard item={item as RawWebsiteItem} onOpen={onOpen} />
  return <WelfareCard item={item as RawWelfareItem} onOpen={onOpen} />
}

function ExternalButtons({ onOpen, onToast, urls }: {
  onOpen: (url: string) => void
  onToast: (message: string, tone?: ToastState['tone']) => void
  urls: { label: string; value: unknown; icon: 'site' | 'github' }[]
}) {
  const buttons = urls.filter((entry) => isSafeExternalUrl(entry.value))
  if (buttons.length === 0) return null
  return (
    <div className="pa-toolwelfare-detail__actions">
      {buttons.map((entry) => (
        <button key={entry.label} type="button" className="pa-secondary-button" onClick={() => onOpen((entry.value as string).trim())}>
          {entry.icon === 'github' ? <GithubLogo aria-hidden="true" size={16} /> : <Globe aria-hidden="true" size={16} />}
          {entry.label}
        </button>
      ))}
    </div>
  )
}

function DetailContent({ selection }: { selection: Selection }) {
  const { tab, item } = selection

  if (tab === 'software') {
    const software = item as RawSoftwareItem
    return (
      <>
        {software.warning && (
          <div className="pa-toolwelfare-notice">
            <WarningCircle aria-hidden="true" size={18} weight="fill" />
            <MarkdownBlock source={software.warning} />
          </div>
        )}
        {software.description && <p className="pa-toolwelfare-detail__lede">{software.description}</p>}
        {software.body && <MarkdownBlock source={software.body} />}
      </>
    )
  }

  if (tab === 'websites') {
    const website = item as RawWebsiteItem
    return (
      <>
        {website.lede && <p className="pa-toolwelfare-detail__lede">{website.lede}</p>}
        {website.featuredSites && website.featuredSites.length > 0 && (
          <section className="pa-toolwelfare-detail__section">
            <h4>精选站点</h4>
            <ul className="pa-toolwelfare-sitelist">
              {website.featuredSites.map((site, index) => (
                <li key={`${site.name ?? ''}-${index}`}>
                  <div>
                    <strong>{site.name}</strong>
                    {site.description && <span>{site.description}</span>}
                  </div>
                  {isSafeExternalUrl(site.url) && (
                    <a href={site.url.trim()} target="_blank" rel="noopener noreferrer">访问 <ArrowSquareOut aria-hidden="true" size={13} /></a>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        {website.bodyMarkdown && <MarkdownBlock source={website.bodyMarkdown} />}
      </>
    )
  }

  const welfare = item as RawWelfareItem
  return (
    <>
      <dl className="pa-toolwelfare-facts">
        {welfare.value && <div><dt>到手价值</dt><dd>{welfare.value}</dd></div>}
        {welfare.level && <div><dt>参与门槛</dt><dd>{welfare.level}</dd></div>}
        {welfare.deadline && <div><dt>时效</dt><dd>{welfare.deadline}</dd></div>}
        {welfare.updated && <div><dt>更新</dt><dd>{welfare.updated}</dd></div>}
      </dl>
      {welfare.notice && (
        <div className="pa-toolwelfare-notice">
          <WarningCircle aria-hidden="true" size={18} weight="fill" />
          <div>
            {welfare.notice.label && <strong>{welfare.notice.label}</strong>}
            {welfare.notice.text && <MarkdownBlock source={welfare.notice.text} />}
          </div>
        </div>
      )}
      {welfare.lede && <p className="pa-toolwelfare-detail__lede">{welfare.lede}</p>}
      {welfare.sections?.map((section, index) => (
        <section key={`${section.heading}-${index}`} className="pa-toolwelfare-detail__section">
          <h4>{section.heading}</h4>
          {section.paragraphs?.map((paragraph, pIndex) => <MarkdownBlock key={pIndex} source={paragraph} />)}
        </section>
      ))}
      {welfare.offers && welfare.offers.length > 0 && (
        <section className="pa-toolwelfare-detail__section">
          <h4>相关链接</h4>
          <ul className="pa-toolwelfare-sitelist">
            {welfare.offers.map((offer, index) => (
              <li key={`${offer.name ?? ''}-${index}`}>
                <div>
                  <strong>{offer.name}</strong>
                  {offer.note && <span>{offer.note}</span>}
                </div>
                {isSafeExternalUrl(offer.url) && (
                  <a href={offer.url.trim()} target="_blank" rel="noopener noreferrer">前往 <ArrowSquareOut aria-hidden="true" size={13} /></a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {welfare.claimSteps && welfare.claimSteps.length > 0 && (
        <section className="pa-toolwelfare-detail__section">
          <h4>领取步骤</h4>
          <ol className="pa-toolwelfare-steps">
            {welfare.claimSteps.map((step, index) => <li key={index}><MarkdownBlock source={step} /></li>)}
          </ol>
        </section>
      )}
      {welfare.cautions && welfare.cautions.length > 0 && (
        <section className="pa-toolwelfare-detail__section">
          <h4>注意事项</h4>
          <ul className="pa-toolwelfare-cautions">
            {welfare.cautions.map((caution, index) => (
              <li key={index}><WarningCircle aria-hidden="true" size={15} weight="fill" /><MarkdownBlock source={caution} /></li>
            ))}
          </ul>
        </section>
      )}
      {welfare.faq && welfare.faq.length > 0 && (
        <section className="pa-toolwelfare-detail__section">
          <h4>常见问题</h4>
          {welfare.faq.map((entry, index) => (
            <div key={index} className="pa-toolwelfare-faq">
              <strong>{entry.q}</strong>
              {entry.a && <MarkdownBlock source={entry.a} />}
            </div>
          ))}
        </section>
      )}
    </>
  )
}

export function ToolWelfarePage({ onToast }: {
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const [tab, setTab] = useState<ToolTab>('software')
  const dataset = useDataset(datasetLoader, tab)
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const [visible, setVisible] = useState(PAGE_SIZE)
  const [selected, setSelected] = useState<Selection | null>(null)

  const counts = manifest.datasets

  const currentDataset = dataset.status === 'ready' ? dataset.data : EMPTY_DATASET
  const isLoading = dataset.status === 'loading' || dataset.status === 'idle'
  const loadFailed = dataset.status === 'error'
  const categories = useMemo(() => categoryOptions(currentDataset), [currentDataset])
  const filtered = useMemo(
    () => filterItems(currentDataset, query).filter((item) => {
      if (!category) return true
      const label = (item as RawWebsiteItem | RawWelfareItem).categoryLabel
      return label === category
    }),
    [currentDataset, query, category],
  )

  useEffect(() => {
    setVisible(PAGE_SIZE)
  }, [tab, query, category])

  useEffect(() => {
    if (!selected) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelected(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selected])

  const openExternal = (url: string) => {
    if (!isSafeExternalUrl(url)) {
      onToast('链接不可用', 'warning')
      return
    }
    window.open(url.trim(), '_blank', 'noopener')
  }

  const openDetail = (target: ToolTab, item: RawToolWelfareItem) => {
    if (target === 'software') setSelected({ tab: 'software', item: item as RawSoftwareItem })
    else if (target === 'websites') setSelected({ tab: 'websites', item: item as RawWebsiteItem })
    else setSelected({ tab: 'welfare', item: item as RawWelfareItem })
  }

  const syncLabel = manifest.source.kind === 'local' ? `本地仓库 ${manifest.source.path ?? ''}` : String(manifest.source.url ?? '')
  const syncDate = manifest.generatedAt.slice(0, 10)

  const selectedUrls = selected?.tab === 'software'
    ? [
        { label: '官网', value: (selected.item as RawSoftwareItem).website, icon: 'site' as const },
        { label: 'GitHub', value: (selected.item as RawSoftwareItem).github, icon: 'github' as const },
      ]
    : selected?.tab === 'websites'
      ? [{ label: '访问网站', value: (selected.item as RawWebsiteItem).url, icon: 'site' as const }]
      : []

  return (
    <div className="pa-page">
      <PageIntro
        title="工具羊毛"
        description={`免费工具、有趣网站与福利羊毛精选。数据同步自 ${syncLabel} · ${syncDate} · 软件 ${counts.software.count} 条 / 网站 ${counts.websites.count} 条 / 福利 ${counts.welfare.count} 条。`}
      />

      <section className="pa-panel pa-toolwelfare-panel" aria-busy={isLoading}>
        <div className="pa-toolwelfare-toolbar">
          <div className="pa-toolwelfare-tabs" role="tablist" aria-label="工具羊毛分类切换">
            {TAB_ORDER.map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                data-active={tab === key}
                className="pa-toolwelfare-tab"
                onClick={() => { setTab(key); setCategory('') }}
              >
                {TAB_LABELS[key]}
                <span>{counts[key].count}</span>
              </button>
            ))}
          </div>
          <div className="pa-toolwelfare-search" role="search">
            <MagnifyingGlass aria-hidden="true" size={17} />
            <label className="pa-visually-hidden" htmlFor="pa-toolwelfare-search">搜索{TAB_LABELS[tab]}</label>
            <input
              id="pa-toolwelfare-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={SEARCH_PLACEHOLDERS[tab]}
            />
          </div>
        </div>

        {tab !== 'software' && categories.length > 0 && (
          <div className="pa-toolwelfare-chips" role="group" aria-label="分类筛选">
            <button type="button" className="pa-toolwelfare-chip" data-active={!category} onClick={() => setCategory('')}>全部</button>
            {categories.map((item) => (
              <button
                key={item.label}
                type="button"
                className="pa-toolwelfare-chip"
                data-active={category === item.label}
                onClick={() => setCategory(item.label)}
              >
                {item.label} <span>{item.count}</span>
              </button>
            ))}
          </div>
        )}

        <p className="pa-toolwelfare-count" role="status" aria-live="polite">
          {isLoading ? `正在加载${TAB_LABELS[tab]}…` : loadFailed ? `${TAB_LABELS[tab]}加载失败` : `共 ${filtered.length} 条结果`}
        </p>

        {isLoading ? (
          <div className="pa-empty-state">正在载入数据，请稍候…</div>
        ) : loadFailed ? (
          <EmptyState title="数据暂时无法载入" description="请检查网络或稍后重试。其他分类仍可正常浏览。" action="重试加载" onAction={() => void datasetLoader.load(tab)} />
        ) : filtered.length === 0 ? (
          <EmptyState title="没有匹配的内容" description="换个关键词或分类试试" action="清空筛选" onAction={() => { setQuery(''); setCategory('') }} />
        ) : (
          <>
            <div className="pa-toolwelfare-grid">
              {filtered.slice(0, visible).map((item) => (
                <Card key={item.slug} tab={tab} item={item} onOpen={() => openDetail(tab, item)} />
              ))}
            </div>
            {filtered.length > visible && (
              <button type="button" className="pa-secondary-button pa-toolwelfare-more" onClick={() => setVisible((current) => current + PAGE_SIZE)}>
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
          <div className="pa-modal pa-toolwelfare-modal" role="dialog" aria-modal="true" aria-labelledby="pa-toolwelfare-detail-title">
            <div className="pa-modal__head">
              <h3 id="pa-toolwelfare-detail-title">{displayTitle(selected.item)}</h3>
              <button type="button" className="pa-icon-button" aria-label="关闭详情" onClick={() => setSelected(null)}>
                <X aria-hidden="true" size={20} />
              </button>
            </div>
            <div className="pa-modal__body">
              <div className="pa-toolwelfare-detail__meta">
                <Badge>{TAB_LABELS[selected.tab]}</Badge>
                {'categoryLabel' in selected.item && typeof (selected.item as RawWebsiteItem | RawWelfareItem).categoryLabel === 'string' && (
                  <Badge soft>{(selected.item as RawWebsiteItem | RawWelfareItem).categoryLabel}</Badge>
                )}
                {'date' in selected.item && typeof (selected.item as RawSoftwareItem | RawWebsiteItem | RawWelfareItem).date === 'string' && (
                  <Badge soft>{(selected.item as { date: string }).date}</Badge>
                )}
              </div>
              <DetailContent selection={selected} />
              <ExternalButtons onOpen={openExternal} onToast={onToast} urls={selectedUrls} />
            </div>
            <div className="pa-modal__footer">
              <button type="button" className="pa-secondary-button" onClick={() => openExternal(sourceUrlOf(selected.tab, selected.item))}>
                <ArrowSquareOut aria-hidden="true" size={16} />查看原文
              </button>
              <button type="button" className="pa-primary-button" onClick={() => setSelected(null)}>知道了</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
