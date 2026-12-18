import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyArticleWorkflow } from '../../../shared/articleWorkflow'
import { HostError } from '../hostClient/client'
import type { GraphicSession } from '../hostClient/types'
import { GraphicDraftSaver } from './graphicDraft'

const draft: GraphicSession = {
  topic: '旧稿', sourceText: '', pageCount: 4, textPick: 'text::model', imagePick: '',
  storyboard: null, sessionId: '', pages: [], articleWorkflow: emptyArticleWorkflow(),
}

afterEach(() => vi.useRealTimers())

describe('公众号草稿保存', () => {
  it('restores without writes, including a change undone before debounce', async () => {
    vi.useFakeTimers()
    const save = vi.fn()
    const saver = new GraphicDraftSaver('v1', save, vi.fn())
    saver.update(draft)
    saver.update(structuredClone(draft))
    saver.update({ ...draft, topic: '临时修改' })
    saver.update(draft)
    await vi.runAllTimersAsync()
    expect(await saver.flush()).toBe('v1')
    expect(saver.dirty).toBe(false)
    expect(save).not.toHaveBeenCalled()
  })

  it('flushes the latest edit before navigation without a second timer write', async () => {
    vi.useFakeTimers()
    const save = vi.fn().mockResolvedValue('v1')
    const saver = new GraphicDraftSaver(null, save, vi.fn())
    saver.update(draft)
    saver.update({ ...draft, topic: '输入中' })
    saver.update({ ...draft, topic: '最终' })
    expect(save).not.toHaveBeenCalled()
    await saver.flush()
    await vi.runAllTimersAsync()
    expect(save).toHaveBeenCalledExactlyOnceWith({ ...draft, topic: '最终' }, null)
  })

  it('serializes edits and waits even for a revert during an in-flight save', async () => {
    vi.useFakeTimers()
    let release!: (value: string) => void
    const save = vi.fn().mockReturnValueOnce(new Promise<string>((resolve) => { release = resolve })).mockResolvedValue('v3')
    const saver = new GraphicDraftSaver('v1', save, vi.fn())
    saver.update(draft)
    saver.update({ ...draft, topic: '修改中' })
    await vi.advanceTimersByTimeAsync(300)
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ topic: '修改中' }), 'v1')
    saver.update(draft)
    expect(saver.dirty).toBe(true)
    const leaving = saver.flush()
    expect(saver.flush()).toBe(leaving)
    release('v2')
    expect(await leaving).toBe('v3')
    expect(save).toHaveBeenLastCalledWith(draft, 'v2')
    expect(saver.dirty).toBe(false)
  })

  it.each([[409, '其他标签页'], [0, '网络'], [413, '超过上限']] as const)('keeps unsaved changes and the revision after HTTP %i', async (status, message) => {
    const save = vi.fn().mockRejectedValueOnce(new HostError('超过上限', status)).mockResolvedValue('v2')
    const report = vi.fn()
    const saver = new GraphicDraftSaver('v1', save, report)
    saver.update(draft)
    saver.update({ ...draft, topic: '新稿' })
    await expect(saver.flush()).rejects.toThrow(message)
    expect(saver.dirty).toBe(true)
    expect(report).toHaveBeenLastCalledWith({ state: 'failed', message: expect.stringContaining(message) })
    await saver.flush()
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ topic: '新稿' }), 'v1')
    expect(saver.dirty).toBe(false)
  })
})
