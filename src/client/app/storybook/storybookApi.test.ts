import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultStorybookSettings } from '../../../shared/storybook/presets'
import * as api from '../hostClient/storybook'

afterEach(() => vi.unstubAllGlobals())
function transport(result: unknown = {}) {
  const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
describe('storybook Host transport contract', () => {
  it('uses the original authenticated Host route and wraps settings for create/update', async () => {
    const fetch = transport({ id: 'test-book' })
    await api.createStorybook(defaultStorybookSettings)
    expect(fetch).toHaveBeenCalledWith('/api/paipiange.storybook.create', expect.objectContaining({ method: 'POST', body: JSON.stringify({ settings: defaultStorybookSettings }) }))
    await api.updateStorybook({ bookId: 'test-book', expectedRevision: 3, settings: defaultStorybookSettings })
    expect(fetch).toHaveBeenLastCalledWith('/api/paipiange.storybook.update', expect.objectContaining({ method: 'PATCH' }))
  })
  it('encodes library queries and isolates private asset URLs by book', async () => {
    const fetch = transport({ items: [], total: 0 })
    await api.listStorybooks(20, 40, 'test & query')
    expect(fetch.mock.calls[0][0]).toBe('/api/paipiange.storybook.list?limit=20&offset=40&query=test+%26+query')
    expect(api.storybookAssetUrl('book-a', 'asset-a')).toBe('/api/paipiange.storybook.asset?bookId=book-a&id=asset-a')
    expect(api.storybookAssetUrl('book-b', 'asset-a')).not.toBe(api.storybookAssetUrl('book-a', 'asset-a'))
  })
  it('keeps revisions and idempotency IDs in task requests', async () => {
    const fetch = transport({ taskIds: ['test-task'] })
    const input = { bookId: 'test-book', expectedRevision: 4, clientRequestId: 'test-request' }
    await api.verifyStorybookReference(input)
    expect(fetch).toHaveBeenCalledWith('/api/paipiange.storybook.reference.verify', expect.objectContaining({ method: 'POST', body: JSON.stringify(input) }))
    await api.planStorybook({ ...input, replaceExisting: true })
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ ...input, replaceExisting: true })
  })
  it('targets a single page when retrying without creating another generation request', async () => {
    const fetch = transport({ changed: 1 })
    await api.controlStorybookTasks('test-book', 'retry', 'test-page')
    expect(fetch).toHaveBeenCalledWith('/api/paipiange.storybook.tasks', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ bookId: 'test-book', action: 'retry', pageId: 'test-page' }),
    }))
  })
  it('uses a DELETE body with optimistic revision rather than a generic creation delete', async () => {
    const fetch = transport({ ok: true })
    await api.deleteStorybook({ bookId: 'test-book', expectedRevision: 5 })
    expect(fetch).toHaveBeenCalledWith('/api/paipiange.storybook.delete', expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ bookId: 'test-book', expectedRevision: 5 }) }))
  })
  it('propagates Host conflict and unavailable errors, without local fallbacks', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: '版本已变化' }), { status: 409 })))
    await expect(api.updateStorybook({ bookId: 'test-book', expectedRevision: 1, settings: defaultStorybookSettings })).rejects.toMatchObject({ status: 409 })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    await expect(api.createStorybook(defaultStorybookSettings)).rejects.toMatchObject({ status: 0 })
  })
})
