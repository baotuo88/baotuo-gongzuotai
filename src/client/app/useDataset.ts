import { useEffect, useSyncExternalStore } from 'react'
import type { createDatasetLoader, DatasetState } from './datasetLoader'

const IDLE = { status: 'idle' } as const

/** Import only the requested dataset; cached data survives page navigation. */
export function useDataset<K extends string, T>(
  loader: ReturnType<typeof createDatasetLoader<K, T>>,
  key: K,
  enabled = true,
): DatasetState<T> {
  const snapshot = useSyncExternalStore(loader.subscribe, loader.getSnapshot, loader.getSnapshot)
  useEffect(() => {
    if (enabled) void loader.load(key)
  }, [loader, key, enabled])
  return snapshot[key] ?? IDLE
}
