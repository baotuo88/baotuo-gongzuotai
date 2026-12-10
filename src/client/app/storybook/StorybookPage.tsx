import { ArrowCounterClockwise, ArrowLeft, BookOpen, Copy, Plus, Trash } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import type { StorybookLibraryItem, StorybookSettings, StorybookSort } from '../../../shared/storybook/types'
import { defaultStorybookSettings } from '../../../shared/storybook/presets'
import { listBackends, type Backend } from '../hostClient'
import {
  createStorybook, duplicateStorybook, listStorybooks, purgeStorybook,
  restoreStorybook, storybookAssetUrl,
} from '../hostClient/storybook'
import { formatLocalTime } from '../primitives'
import { StorybookSetup } from './StorybookSetup'
import { StorybookEditor } from './StorybookEditor'
import { derivedStatusLabels, estimateImages, resolveDefaultModels, saveLastModelPicks, storybookError } from './storybookState'
import storybookStyles from './storybook.css?raw'

export interface StorybookTarget { bookId: string; pageId: string | null; key: string }

export function StorybookPage({ target, onOpenSettings, onDirtyChange }: {
  target: StorybookTarget | null; onOpenSettings: () => void; onDirtyChange: (dirty: boolean) => void
}) {
  const [bookId, setBookId] = useState<string | null>(target?.bookId ?? null)
  const [pageId, setPageId] = useState<string | null>(target?.pageId ?? null)
  const [backends, setBackends] = useState<Backend[]>([])
  const [modelError, setModelError] = useState('')
  const [items, setItems] = useState<StorybookLibraryItem[]>([])
  const [total, setTotal] = useState(0)
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<StorybookSort>('updated_desc')
  const [showTrash, setShowTrash] = useState(false)
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [creating, setCreating] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [setup, setSetup] = useState<StorybookSettings | null>(null)
  const [createConsent, setCreateConsent] = useState(true)
  const dirty = useRef(false)
  const alive = useRef(false)
  const creatingRef = useRef(false)
  const markDirty = (value: boolean) => { dirty.current = value; onDirtyChange(value) }

  useEffect(() => {
    alive.current = true
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty.current) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', beforeUnload)
    return () => { alive.current = false; onDirtyChange(false); window.removeEventListener('beforeunload', beforeUnload) }
  }, [onDirtyChange])

  useEffect(() => {
    if (target?.bookId) {
      setBookId(target.bookId)
      setPageId(target.pageId)
    }
  }, [target?.key, target?.bookId, target?.pageId])

  useEffect(() => {
    let disposed = false
    listBackends().then(value => { if (!disposed) { setBackends(value); setModelError('') } }).catch(cause => { if (!disposed) setModelError(storybookError(cause)) })
    return () => { disposed = true }
  }, [reload])

  useEffect(() => {
    if (bookId) return
    const abort = new AbortController()
    setLoading(true)
    listStorybooks(20, offset, search, abort.signal, sort, showTrash).then(result => {
      if (abort.signal.aborted) return
      setItems(result.items); setTotal(result.total); setError('')
    }).catch(cause => { if (!abort.signal.aborted) setError(storybookError(cause)) }).finally(() => { if (!abort.signal.aborted) setLoading(false) })
    return () => abort.abort()
  }, [bookId, search, offset, sort, showTrash, reload])

  const leave = () => !dirty.current || window.confirm('有未保存的设置、授权或编辑。放弃这些修改并离开吗？')
  const open = (id: string) => { if (!leave()) return; markDirty(false); setSetup(null); setBookId(id); setPageId(null) }
  const back = () => { if (!leave()) return; markDirty(false); setBookId(null); setPageId(null); setReload(x => x + 1) }

  const create = async () => {
    if (!setup || creatingRef.current) return
    creatingRef.current = true; setCreating(true); setError('')
    try {
      saveLastModelPicks(setup)
      const consent = createConsent
        ? {
            guardian: true,
            text: Boolean(setup.textBackendId),
            image: Boolean(setup.imageBackendId),
            photo: false,
          }
        : undefined
      const book = await createStorybook(setup, consent)
      if (!alive.current) return
      markDirty(false); setSetup(null); setBookId(book.id); setPageId(null)
    } catch (cause) { if (alive.current) setError(storybookError(cause)) }
    finally { creatingRef.current = false; if (alive.current) setCreating(false) }
  }

  const runBookAction = async (id: string, action: () => Promise<string>) => {
    if (busyId) return
    setBusyId(id); setError(''); setNotice('')
    try {
      const msg = await action()
      if (!alive.current) return
      setNotice(msg)
      setReload(x => x + 1)
    } catch (cause) {
      if (alive.current) setError(storybookError(cause))
    } finally {
      if (alive.current) setBusyId(null)
    }
  }

  if (bookId) {
    return (
      <>
        <style>{storybookStyles}</style>
        <StorybookEditor
          key={bookId}
          bookId={bookId}
          initialPageId={pageId}
          backends={backends}
          modelError={modelError}
          onBack={back}
          onDeleted={() => { markDirty(false); setBookId(null); setReload(x => x + 1) }}
          onOpenSettings={onOpenSettings}
          onDirtyChange={onDirtyChange}
          dirtyRef={dirty}
        />
      </>
    )
  }

  return (
    <section className="pa-sb" aria-label="专属童话书作品库">
      <style>{storybookStyles}</style>
      <header className="pa-sb-heading">
        <div>
          <span className="pa-sb-eyebrow">专属童话书</span>
          <h1>让小小主角，走进自己的故事</h1>
          <p>照片可选。先确认角色，再审核故事，逐页生成插画、双语配音并导出 PDF / HTML / 离线有声 ZIP。</p>
        </div>
        <div className="pa-sb-actions">
          <button
            type="button"
            className="pa-secondary-button"
            aria-pressed={showTrash}
            disabled={creating}
            onClick={() => { setShowTrash(v => !v); setOffset(0); setNotice('') }}
          >
            <Trash size={16} aria-hidden="true" />{showTrash ? '返回作品库' : '回收站'}
          </button>
          <button
            type="button"
            className="pa-primary-button"
            disabled={creating || loading || Boolean(error)}
            onClick={() => {
              if (!leave()) return
              setShowTrash(false)
              setCreateConsent(true)
              setSetup({ ...defaultStorybookSettings, ...resolveDefaultModels(backends) })
              markDirty(true)
            }}
          >
            <Plus size={18} aria-hidden="true" />新建童话书
          </button>
        </div>
      </header>
      <p className="pa-sb-hint">项目保存在服务端私有数据目录，不使用浏览器临时项目。请使用虚构昵称；视频动画、批量订单与实体印刷将在前三阶段全部验收后再启动。</p>
      {error && <div className="pa-sb-error" role="alert">{error}<button type="button" className="pa-secondary-button" onClick={() => setReload(x => x + 1)}>重新连接</button></div>}
      {notice && <p className="pa-sb-notice" role="status">{notice}</p>}
      {modelError && <p className="pa-sb-warning" role="status">模型列表：{modelError}</p>}

      {setup ? (
        <section className="pa-sb-new pa-panel">
          <header className="pa-sb-heading">
            <h2>新建故事</h2>
            <button type="button" className="pa-secondary-button" disabled={creating} onClick={() => { if (leave()) { setSetup(null); markDirty(false) } }}>
              <ArrowLeft aria-hidden="true" size={16} />返回作品库
            </button>
          </header>
          <StorybookSetup settings={setup} onChange={setSetup} backends={backends} disabled={creating} onOpenSettings={onOpenSettings} compactAdvanced />
          <label className="pa-sb-inline-check">
            <input type="checkbox" checked={createConsent} disabled={creating} onChange={e => setCreateConsent(e.target.checked)} />
            <span>
              我是监护人或已获合法授权，同意所选文字/图片模型处理本次虚构故事设定与角色图（进入后可直接生成；上传原照时会单独确认）
            </span>
          </label>
          <p className="pa-sb-hint">计划图片：{estimateImages(setup.requestedPages + 2, setup.imageUnitPrice)}（含 1 张角色图 + 1 张封面 + {setup.requestedPages} 张正文）。新建只保存项目，不调用模型。</p>
          <button type="button" className="pa-primary-button" disabled={creating || !setup.protagonistName.trim()} onClick={() => void create()}>
            {creating ? '正在创建…' : '创建并进入第 1 步：生成角色'}
          </button>
        </section>
      ) : (
        <>
          <form className="pa-sb-search" onSubmit={e => { e.preventDefault(); setOffset(0); setSearch(query.trim()); setReload(x => x + 1) }}>
            <label className="pa-visually-hidden" htmlFor="pa-sb-search">搜索作品</label>
            <input id="pa-sb-search" value={query} onChange={e => setQuery(e.target.value)} placeholder={showTrash ? '搜索回收站作品' : '搜索书名或主角昵称'} />
            <label className="pa-visually-hidden" htmlFor="pa-sb-sort">排序方式</label>
            <select id="pa-sb-sort" value={sort} onChange={e => { setSort(e.target.value as StorybookSort); setOffset(0) }}>
              <option value="updated_desc">最近更新</option>
              <option value="created_desc">最新创建</option>
              <option value="updated_asc">最早更新</option>
              <option value="title_asc">按书名排序</option>
            </select>
            <button type="submit" className="pa-secondary-button">搜索</button>
            <button type="button" className="pa-secondary-button" onClick={() => setReload(x => x + 1)}>刷新</button>
          </form>

          {loading ? (
            <p role="status">正在读取{showTrash ? '回收站' : '作品库'}…</p>
          ) : !error && !items.length ? (
            <div className="pa-sb-empty">
              <BookOpen size={48} aria-hidden="true" />
              <h2>{showTrash ? '回收站为空' : search ? '没有匹配作品' : '第一本故事，从一个主角开始'}</h2>
              <p>{showTrash ? '软删除的作品会暂存在这里，支持恢复或永久清理。' : '还没有生成内容。新建项目后可用描述生成角色，或上传有权使用的照片。'}</p>
            </div>
          ) : (
            <div className="pa-sb-library">
              {items.map(book => (
                <article className="pa-sb-book-card" key={book.id}>
                  <button
                    type="button"
                    className="pa-sb-book-main"
                    disabled={showTrash || busyId === book.id}
                    onClick={() => open(book.id)}
                  >
                    <div className="pa-sb-book-cover">
                      {book.coverAssetId && !showTrash ? (
                        <img src={storybookAssetUrl(book.id, book.coverAssetId)} alt="" loading="lazy" />
                      ) : (
                        <BookOpen size={36} aria-hidden="true" />
                      )}
                      <span className="pa-sb-status-pill" data-status={book.derivedStatus}>
                        {derivedStatusLabels[book.derivedStatus]}
                      </span>
                    </div>
                    <strong>{book.title || `${book.settings.protagonistName}的童话书`}</strong>
                    <span>
                      {book.pageCount ? `共 ${book.pageCount} 页 · 已出图 ${book.successCount}/${book.pageCount}` : `计划 ${book.settings.requestedPages} 页正文 + 封面`}
                    </span>
                    <small>更新于 {formatLocalTime(book.updatedAt)} · v{book.revision}</small>
                  </button>
                  <div className="pa-sb-book-footer">
                    {showTrash ? (
                      <>
                        <button
                          type="button"
                          className="pa-secondary-button"
                          disabled={busyId === book.id}
                          onClick={() => void runBookAction(book.id, async () => { await restoreStorybook(book.id); return `已恢复《${book.title || book.settings.protagonistName}》。` })}
                        >
                          <ArrowCounterClockwise size={15} aria-hidden="true" />恢复
                        </button>
                        <button
                          type="button"
                          className="pa-secondary-button"
                          disabled={busyId === book.id}
                          onClick={() => {
                            if (!window.confirm(`永久清理《${book.title || book.settings.protagonistName}》？\n将删除本项目私有图片、历史记录、导出文件并脱敏关联任务；共享素材会被引用保护，历史备份与供应商副本不会同步删除。此操作不可恢复。`)) return
                            void runBookAction(book.id, async () => {
                              const res = await purgeStorybook(book.id)
                              return `已永久清理：删除 ${res.deletedAssets} 个私有素材、${res.deletedExports} 个导出文件（保留 ${res.retainedSharedAssets} 个受引用保护素材）。`
                            })
                          }}
                        >
                          <Trash size={15} aria-hidden="true" />永久清理
                        </button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="pa-secondary-button" disabled={busyId === book.id} onClick={() => open(book.id)}>
                          继续编辑
                        </button>
                        <button
                          type="button"
                          className="pa-secondary-button"
                          disabled={busyId === book.id}
                          onClick={() => void runBookAction(book.id, async () => {
                            const copy = await duplicateStorybook(book.id)
                            return `已复制作品《${copy.title}》（独立副本，不含原照与旧任务）。`
                          })}
                        >
                          <Copy size={15} aria-hidden="true" />复制
                        </button>
                      </>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}

          {total > 20 && (
            <nav className="pa-sb-actions" aria-label="作品库分页">
              <button type="button" className="pa-secondary-button" disabled={offset === 0 || loading} onClick={() => setOffset(n => Math.max(0, n - 20))}>上一批</button>
              <span>{offset + 1}–{Math.min(offset + 20, total)} / {total}</span>
              <button type="button" className="pa-secondary-button" disabled={offset + 20 >= total || loading} onClick={() => setOffset(n => n + 20)}>下一批</button>
            </nav>
          )}
        </>
      )}
    </section>
  )
}
