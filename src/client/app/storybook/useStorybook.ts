import { useCallback, useEffect, useRef, useState } from 'react'
import type { StorybookDetail } from '../../../shared/storybook/types'
import { getStorybook } from '../hostClient/storybook'
import { storybookError } from './storybookState'

/** Host owns reconciliation; polling only reads its current projection. */
export function useStorybook(bookId: string) {
  const [detail, setDetail] = useState<StorybookDetail | null>(null)
  const [connectionError, setConnectionError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(false)
  const writing = useRef(false)
  const request = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const activeRef = useRef(false)
  const refresh = useCallback(async () => {
    const version = ++request.current
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    try {
      const next = await getStorybook(bookId, abort.signal)
      if (!alive.current || version !== request.current) return
      if (next.book.id !== bookId) throw new Error('Host 返回了其他作品的数据，已拒绝显示。')
      activeRef.current = next.progress.active > 0
      setDetail(previous => previous && previous.book.revision > next.book.revision ? previous : next)
      setConnectionError('')
    } catch (cause) {
      if (alive.current && version === request.current && !abort.signal.aborted) setConnectionError(storybookError(cause))
    }
  }, [bookId])
  useEffect(() => {
    alive.current = true
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    const tick = async () => {
      if (!writing.current) await refresh()
      if (!stopped) timer = setTimeout(tick, activeRef.current ? 1200 : 3000)
    }
    void tick()
    return () => { stopped = true; alive.current = false; ++request.current; clearTimeout(timer); controller.current?.abort() }
  }, [refresh])
  const run = async <T,>(operation: () => Promise<T>, message: string | ((result: T) => string), after?: (result: T) => void) => {
    if (writing.current) return
    writing.current = true
    setBusy(true)
    setError('')
    setNotice('')
    ++request.current
    controller.current?.abort()
    try {
      const result = await operation()
      if (!alive.current) return
      after?.(result)
      setNotice(typeof message === 'function' ? message(result) : message)
      await refresh()
    } catch (cause) {
      if (alive.current) setError(storybookError(cause))
    } finally {
      writing.current = false
      if (alive.current) setBusy(false)
    }
  }
  return { detail, connectionError, error, notice, busy, refresh, run }
}
