import { describe, expect, it, vi } from 'vitest'
import { createDatasetLoader } from './datasetLoader'

describe('dataset loader', () => {
  it('loads only requested data, deduplicates pending work and caches empty results', async () => {
    const software = vi.fn(async () => [] as string[])
    const websites = vi.fn(async () => ['site'])
    const loader = createDatasetLoader({ software, websites })
    expect(loader.getSnapshot()).toEqual({})
    const first = loader.load('software')
    expect(loader.load('software')).toBe(first)
    expect(loader.getSnapshot()).toEqual({ software: { status: 'loading' } })
    await first
    const snapshot = loader.getSnapshot()
    await loader.load('software')
    expect(loader.getSnapshot()).toBe(snapshot)
    expect(snapshot.software).toEqual({ status: 'ready', data: [] })
    expect(software).toHaveBeenCalledTimes(1)
    expect(websites).not.toHaveBeenCalled()
  })

  it('keeps failures local and retries without exposing internal errors', async () => {
    const software = vi.fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(new Error('internal details'))
      .mockResolvedValueOnce(['tool'])
    const loader = createDatasetLoader({ software, websites: async () => ['site'] })
    await Promise.all([loader.load('software'), loader.load('websites')])
    expect(loader.getSnapshot()).toEqual({
      software: { status: 'error' }, websites: { status: 'ready', data: ['site'] },
    })
    await loader.load('software')
    expect(loader.getSnapshot().software).toEqual({ status: 'ready', data: ['tool'] })
    expect(software).toHaveBeenCalledTimes(2)
  })

  it('keeps out-of-order completions independent during rapid category changes', async () => {
    let finish!: (items: string[]) => void
    const loader = createDatasetLoader({
      software: () => new Promise<string[]>((resolve) => { finish = resolve }),
      websites: async () => ['site'],
    })
    const first = loader.load('software')
    await loader.load('websites')
    expect(loader.getSnapshot().software?.status).toBe('loading')
    expect(loader.getSnapshot().websites).toEqual({ status: 'ready', data: ['site'] })
    finish(['tool'])
    await first
    expect(loader.getSnapshot().software).toEqual({ status: 'ready', data: ['tool'] })
    expect(loader.getSnapshot().websites).toEqual({ status: 'ready', data: ['site'] })
  })

  it('notifies subscribers with immutable snapshots and supports unsubscribe', async () => {
    const loader = createDatasetLoader({ sample: async () => ['item'] })
    const listener = vi.fn()
    const unsubscribe = loader.subscribe(listener)
    const initial = loader.getSnapshot()
    await loader.load('sample')
    expect(initial).toEqual({})
    expect(listener).toHaveBeenCalledTimes(2)
    unsubscribe()
    await loader.load('sample')
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('handles a synchronous loader error as a retryable failure', async () => {
    const loader = createDatasetLoader({ sample: () => { throw new Error('failed') } })
    await expect(loader.load('sample')).resolves.toBeUndefined()
    expect(loader.getSnapshot().sample).toEqual({ status: 'error' })
  })
})
