import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PaipiangeDatabase } from '../storage/database'
import { TaskRepository } from '../storage/taskRepository'
import { GenerationQueue, QueueTaskError, type QueueExecutionContext } from './GenerationQueue'

const temporaryRoots: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function setup() {
  const root = join(tmpdir(), `paipiange-queue-test-${randomUUID()}`)
  temporaryRoots.push(root)
  const storage = await PaipiangeDatabase.open({ dataRoot: root, seedBuiltin: false })
  return { storage, tasks: new TaskRepository(storage.db) }
}

async function waitFor(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for queue state')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

describe('GenerationQueue', () => {
  it('runs at most two storybook images while ordinary images and text keep running', async () => {
    const { storage, tasks } = await setup()
    vi.useFakeTimers()
    const pending = gate()
    let running = 0
    let peak = 0
    const queue = new GenerationQueue(tasks, { concurrency: 4 })
      .register('image', async (task) => {
        if (task.input.origin) {
          running += 1
          peak = Math.max(peak, running)
          await pending.promise
          running -= 1
        }
        return { image: task.id }
      })
      .register('text', async () => ({ text: 'done' }))
    try {
      const books = [1, 2, 3].map((bookId) => tasks.enqueue({
        kind: 'image', priority: 100, input: { origin: { kind: 'storybook', bookId } }, queuePayload: {},
      }))
      const image = tasks.enqueue({ kind: 'image', queuePayload: {} })
      const text = tasks.enqueue({ kind: 'text', queuePayload: {} })
      queue.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(running).toBe(2)
      expect(tasks.getById(books[2].id)?.status).toBe('queued')
      expect(tasks.getById(image.id)?.status).toBe('success')
      expect(tasks.getById(text.id)?.status).toBe('success')
      expect(vi.getTimerCount()).toBe(0)
      pending.release()
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.list(undefined, 'success')).toHaveLength(5)
      expect(peak).toBe(2)
    } finally {
      queue.stop()
      pending.release()
      await vi.advanceTimersByTimeAsync(0)
      storage.close()
    }
  })

  it('honors Retry-After and stops after three failed attempts', async () => {
    const { storage, tasks } = await setup()
    vi.useFakeTimers()
    const calls: number[] = []
    const task = tasks.enqueue({ kind: 'image', maxAttempts: 3, queuePayload: {} })
    const queue = new GenerationQueue(tasks, { retryBaseDelayMs: 100 })
      .register('image', async () => {
        calls.push(Date.now())
        throw new QueueTaskError('rate limited', 'rate_limit', true, { partial: true }, 250)
      })
    try {
      queue.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.getById(task.id)).toMatchObject({
        status: 'queued', attempt: 1, retryCount: 1,
        availableAt: new Date(calls[0] + 250).toISOString(),
      })
      await vi.advanceTimersByTimeAsync(249)
      expect(calls).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(249)
      expect(calls).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(calls).toEqual([calls[0], calls[0] + 250, calls[0] + 500])
      expect(tasks.getById(task.id)).toMatchObject({
        status: 'failed', attempt: 3, retryCount: 2, errorCode: 'rate_limit', result: { partial: true },
      })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(calls).toHaveLength(3)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      queue.stop()
      storage.close()
    }
  })

  it.each(['success', 'failure', 'missing handler'] as const)('notifies observers on %s', async (outcome) => {
    const { storage, tasks } = await setup()
    vi.useFakeTimers()
    const task = tasks.enqueue({ kind: 'text', queuePayload: {} })
    const queue = new GenerationQueue(tasks)
    const events: string[] = []
    const observer = vi.fn((id: string) => { events.push(tasks.getById(id)!.status) })
    const unsubscribe = queue.onTaskChange(observer)
    if (outcome !== 'missing handler') queue.register('text', async () => {
      if (outcome === 'failure') throw new QueueTaskError('failed', 'fatal', false)
      return { text: 'done' }
    })
    try {
      queue.start()
      await vi.advanceTimersByTimeAsync(0)
      const expectedStatus = outcome === 'success' ? 'success' : 'failed'
      expect(tasks.getById(task.id)?.status).toBe(expectedStatus)
      expect(events).toEqual(outcome === 'missing handler' ? ['failed'] : ['running', expectedStatus])
      expect(observer).toHaveBeenCalledWith(task.id)
      if (outcome === 'missing handler') expect(tasks.getById(task.id)?.errorCode).toBe('queue_handler_missing')
      unsubscribe()
      const next = tasks.enqueue({ kind: 'text', queuePayload: {} })
      observer.mockClear()
      queue.notify()
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.getById(next.id)?.status).toBe(expectedStatus)
      expect(observer).not.toHaveBeenCalled()
    } finally {
      queue.stop()
      storage.close()
    }
  })

  describe.each(['pause/resume', 'stop/start'] as const)('%s with an unsettled execution', (transition) => {
    it.each(['success', 'retryable error', 'fatal error'] as const)('fences a late %s and waits before reclaiming the id', async (outcome) => {
      const { storage, tasks } = await setup()
      vi.useFakeTimers()
      const oldGate = gate()
      const newGate = gate()
      const contexts: QueueExecutionContext[] = []
      const task = tasks.enqueue({ kind: 'image', queuePayload: {} })
      const queue = new GenerationQueue(tasks, { concurrency: 2, retryBaseDelayMs: 0 })
        .register('image', async (_task, context) => {
          contexts.push(context)
          if (contexts.length === 1) {
            await oldGate.promise
            if (outcome !== 'success') throw new QueueTaskError('old error', 'old', outcome === 'retryable error')
            return { image: 'old' }
          }
          await newGate.promise
          return { image: 'new' }
        })
        .register('text', async () => ({ text: 'ordinary' }))
      try {
        queue.start()
        await vi.advanceTimersByTimeAsync(0)
        expect(contexts[0].updateProgress({ progress: 'first attempt' })).toBe(true)
        if (transition === 'pause/resume') {
          expect(queue.pause(task.id)).toBe(true)
          expect(queue.resume(task.id)).toBe(true)
        } else {
          queue.stop()
          queue.start()
        }
        expect(contexts[0].signal.aborted).toBe(true)
        expect(contexts[0].updateProgress({ progress: 'stale' })).toBe(false)
        await vi.advanceTimersByTimeAsync(100)
        expect(contexts).toHaveLength(1)
        expect(tasks.getById(task.id)).toMatchObject({ status: 'queued', attempt: 1, retryCount: 0 })
        expect(vi.getTimerCount()).toBe(0)

        const ordinary = tasks.enqueue({ kind: 'text', queuePayload: {} })
        queue.notify()
        await vi.advanceTimersByTimeAsync(0)
        expect(tasks.getById(ordinary.id)?.status).toBe('success')
        expect(contexts).toHaveLength(1)
        oldGate.release()
        await vi.advanceTimersByTimeAsync(0)
        expect(contexts).toHaveLength(2)
        expect(tasks.getById(task.id)).toMatchObject({
          status: 'running', attempt: 2, retryCount: 0, errorCode: null, result: { progress: 'first attempt' },
        })
        expect(contexts[0].updateProgress({ image: 'stale' })).toBe(false)
        expect(contexts[1].updateProgress({ progress: 'new attempt' })).toBe(true)
        newGate.release()
        await vi.advanceTimersByTimeAsync(0)
        expect(tasks.getById(task.id)).toMatchObject({ status: 'success', result: { image: 'new' }, retryCount: 0 })
        expect(contexts[0].updateProgress({ image: 'stale' })).toBe(false)
        expect(tasks.getById(task.id)?.result).toEqual({ image: 'new' })
      } finally {
        queue.stop()
        oldGate.release()
        newGate.release()
        await vi.advanceTimersByTimeAsync(0)
        storage.close()
      }
    })
  })

  it.each(['success', 'retryable error', 'fatal error'] as const)('cannot write a late %s into an externally recovered attempt', async (outcome) => {
    const { storage, tasks } = await setup()
    vi.useFakeTimers()
    const pending = gate()
    let context!: QueueExecutionContext
    const task = tasks.enqueue({ kind: 'text', queuePayload: {} })
    const queue = new GenerationQueue(tasks)
      .register('text', async (_task, execution) => {
        context = execution
        await pending.promise
        if (outcome !== 'success') throw new QueueTaskError('old error', 'old', outcome === 'retryable error')
        return { text: 'old' }
      })
    try {
      queue.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.recoverInterrupted()).toEqual({ requeued: 1, failed: 0 })
      expect(tasks.claimNext()).toMatchObject({ id: task.id, attempt: 2 })
      tasks.updateProgress(task.id, { text: 'new attempt' })
      const current = tasks.getById(task.id)
      expect(context.signal.aborted).toBe(false)
      expect(context.updateProgress({ text: 'stale' })).toBe(false)
      pending.release()
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.getById(task.id)).toEqual(current)
      tasks.markSuccess(task.id, { text: 'new result' })
      expect(context.updateProgress({ text: 'stale' })).toBe(false)
      expect(tasks.getById(task.id)?.result).toEqual({ text: 'new result' })
    } finally {
      queue.stop()
      pending.release()
      await vi.advanceTimersByTimeAsync(0)
      storage.close()
    }
  })

  it.each(['pause/resume', 'stop/start'] as const)('handles %s from a running observer before opening the request', async (transition) => {
    const { storage, tasks } = await setup()
    vi.useFakeTimers()
    const task = tasks.enqueue({ kind: 'text', queuePayload: {} })
    const handler = vi.fn(async () => ({ text: 'done' }))
    const queue = new GenerationQueue(tasks).register('text', handler)
    queue.onTaskChange((id) => {
      const current = tasks.getById(id)
      if (current?.status !== 'running' || current.attempt !== 1) return
      if (transition === 'pause/resume') {
        queue.pause(id)
        queue.resume(id)
      } else {
        queue.stop()
        queue.start()
      }
    })
    try {
      queue.start()
      await vi.advanceTimersByTimeAsync(0)
      expect(handler).toHaveBeenCalledTimes(1)
      expect(tasks.getById(task.id)).toMatchObject({ status: 'success', attempt: 2, retryCount: 0 })
    } finally {
      queue.stop()
      storage.close()
    }
  })

  it('rejects delayed progress from a non-aborted earlier retry', async () => {
    const { storage, tasks } = await setup()
    vi.useFakeTimers()
    const pending = gate()
    const contexts: QueueExecutionContext[] = []
    const task = tasks.enqueue({ kind: 'text', queuePayload: {} })
    const queue = new GenerationQueue(tasks, { retryBaseDelayMs: 10 })
      .register('text', async (_task, context) => {
        contexts.push(context)
        if (contexts.length === 1) throw new QueueTaskError('temporary')
        await pending.promise
        return { text: 'new' }
      })
    try {
      queue.start()
      await vi.advanceTimersByTimeAsync(10)
      expect(contexts).toHaveLength(2)
      expect(contexts[0].signal.aborted).toBe(false)
      expect(contexts[0].updateProgress({ text: 'stale' })).toBe(false)
      expect(contexts[1].updateProgress({ text: 'current' })).toBe(true)
      expect(tasks.getById(task.id)?.result).toEqual({ text: 'current' })
      pending.release()
      await vi.advanceTimersByTimeAsync(0)
      expect(tasks.getById(task.id)?.result).toEqual({ text: 'new' })
      expect(contexts[1].updateProgress({ text: 'too late' })).toBe(false)
    } finally {
      queue.stop()
      pending.release()
      await vi.advanceTimersByTimeAsync(0)
      storage.close()
    }
  })

  it('enforces concurrency and runs higher-priority work first', async () => {
    const { storage, tasks } = await setup()
    const order: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const queue = new GenerationQueue(tasks, { concurrency: 1, retryBaseDelayMs: 1 })
      .register('image', async (task) => {
        order.push(String(task.queuePayload?.name))
        if (order.length === 1) await firstGate
        return { name: task.queuePayload?.name }
      })

    tasks.enqueue({ kind: 'image', priority: 1, queuePayload: { name: 'low' } })
    tasks.enqueue({ kind: 'image', priority: 10, queuePayload: { name: 'high' } })
    queue.start()
    await waitFor(() => order.length === 1)
    expect(order).toEqual(['high'])
    releaseFirst()
    await waitFor(() => tasks.list('image', 'success').length === 2)
    expect(order).toEqual(['high', 'low'])
    queue.stop()
    storage.close()
  })

  it('retries transient failures and records the final attempt', async () => {
    const { storage, tasks } = await setup()
    let calls = 0
    const task = tasks.enqueue({ kind: 'text', maxAttempts: 3, queuePayload: { topic: '重试' } })
    const queue = new GenerationQueue(tasks, { retryBaseDelayMs: 1 })
      .register('text', async () => {
        calls += 1
        if (calls < 3) throw new QueueTaskError('临时超时', 'timeout')
        return { text: '完成' }
      })

    queue.start()
    await waitFor(() => tasks.getById(task.id)?.status === 'success')
    expect(tasks.getById(task.id)).toMatchObject({ attempt: 3, result: { text: '完成' } })
    queue.stop()
    storage.close()
  })

  it('supports pause and resume without consuming another retry on abort', async () => {
    const { storage, tasks } = await setup()
    let calls = 0
    const task = tasks.enqueue({ kind: 'video', queuePayload: { topic: '暂停' } })
    const queue = new GenerationQueue(tasks)
      .register('video', async (_task, context) => {
        calls += 1
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 500)
          context.signal.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new Error('aborted'))
          }, { once: true })
        })
        return { assetId: 'video' }
      })

    queue.start()
    await waitFor(() => tasks.getById(task.id)?.status === 'running')
    expect(queue.pause(task.id)).toBe(true)
    await waitFor(() => tasks.getById(task.id)?.status === 'paused')
    expect(queue.resume(task.id)).toBe(true)
    await waitFor(() => tasks.getById(task.id)?.status === 'success')
    expect(calls).toBe(2)
    expect(tasks.getById(task.id)?.attempt).toBe(2)
    queue.stop()
    storage.close()
  })
})
