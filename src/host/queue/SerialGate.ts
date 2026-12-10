/**
 * Lightweight abort-aware async mutex used to strictly serialize local
 * GPU/CPU-bound work (local TTS synthesis, local ComfyUI image generation)
 * so ordinary consumer PCs never run overlapping local inference jobs.
 */
export class SerialGate {
  private locked = false
  private readonly waiters: Array<() => void> = []

  get isBusy(): boolean {
    return this.locked
  }

  get waitingCount(): number {
    return this.waiters.length
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw new Error('任务已取消')
    }
    if (this.locked) {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = this.waiters.indexOf(grant)
          if (idx >= 0) this.waiters.splice(idx, 1)
          reject(new Error('任务已取消'))
        }
        const grant = () => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        this.waiters.push(grant)
      })
    } else {
      this.locked = true
    }

    try {
      if (signal?.aborted) throw new Error('任务已取消')
      return await fn()
    } finally {
      const next = this.waiters.shift()
      if (next) {
        next()
      } else {
        this.locked = false
      }
    }
  }
}
