import { HostError } from '../hostClient/client'
import type { GraphicSession } from '../hostClient/types'

export type DraftStatus = { state: 'saved' | 'saving' | 'failed'; message?: string }
type Save = (draft: GraphicSession, expectedUpdatedAt: string | null) => Promise<string | null>

export function draftSaveError(cause: unknown): string {
  if (cause instanceof HostError) {
    if (cause.status === 409) return '其他标签页已更新草稿。请先复制当前修改，再刷新查看最新版本。'
    if (cause.status === 413) return cause.message
    if (cause.status === 401) return '登录已过期，请先复制当前修改，再重新登录。'
  }
  return '草稿保存失败，请检查网络或服务状态后重试。'
}

/** One writer per open studio. Debounce edits, but always drain the latest snapshot before leaving. */
export class GraphicDraftSaver {
  private latest?: { draft: GraphicSession; key: string }
  private savedKey?: string
  private timer?: ReturnType<typeof setTimeout>
  private pending?: Promise<string | null>

  constructor(
    private revision: string | null,
    private readonly save: Save,
    private readonly report: (status: DraftStatus) => void,
  ) {}

  get dirty() {
    return Boolean(this.pending) || this.latest?.key !== this.savedKey
  }

  // First snapshot includes restored/default model selections. Opening a tab must never write.
  update(draft: GraphicSession) {
    const key = JSON.stringify(draft)
    if (this.latest?.key === key) return
    if (!this.latest) this.savedKey = key
    this.latest = { draft, key }
    this.cancelTimer()
    if (this.pending) return
    if (key === this.savedKey) {
      this.report({ state: 'saved' })
      return
    }
    this.report({ state: 'saving' })
    this.timer = setTimeout(() => { void this.flush().catch(() => {}) }, 300)
  }

  cancelTimer() {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  flush(): Promise<string | null> {
    this.cancelTimer()
    if (this.pending) return this.pending
    if (!this.dirty) return Promise.resolve(this.revision)
    this.report({ state: 'saving' })
    this.pending = this.drain()
    return this.pending
  }

  private async drain() {
    try {
      while (this.latest && this.latest.key !== this.savedKey) {
        const { draft, key } = this.latest
        const revision = await this.save(draft, this.revision)
        if (!revision) throw new Error('保存结果缺少草稿版本')
        this.revision = revision
        this.savedKey = key
      }
      this.report({ state: 'saved' })
      return this.revision
    } catch (cause) {
      const message = draftSaveError(cause)
      this.report({ state: 'failed', message })
      throw new Error(message, { cause })
    } finally {
      this.pending = undefined
    }
  }
}
