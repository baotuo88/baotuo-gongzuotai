/** Shared, in-memory cache for bundled datasets. Failed loads can be retried. */
export type DatasetState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error' }

export function createDatasetLoader<K extends string, T>(loaders: Record<K, () => Promise<T>>) {
  let snapshot: Partial<Record<K, DatasetState<T>>> = {}
  const pending = new Map<K, Promise<void>>()
  const listeners = new Set<() => void>()

  function publish(key: K, state: DatasetState<T>) {
    snapshot = { ...snapshot, [key]: state }
    for (const listener of listeners) listener()
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    load(key: K): Promise<void> {
      if (snapshot[key]?.status === 'ready') return Promise.resolve()
      const active = pending.get(key)
      if (active) return active
      // Defer the import until pending is registered, including synchronous throws.
      const request = Promise.resolve().then(loaders[key]).then(
        (data) => publish(key, { status: 'ready', data }),
        () => publish(key, { status: 'error' }),
      ).finally(() => { pending.delete(key) })
      pending.set(key, request)
      publish(key, { status: 'loading' })
      return request
    },
  }
}
