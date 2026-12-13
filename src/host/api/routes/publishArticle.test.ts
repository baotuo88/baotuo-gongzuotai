import { describe, expect, it, vi } from 'vitest'
import { registerPublishRoutes } from './publish'
import type { ApiDeps, RegisterRoute } from './shared'

const valid = {
  title: '公开合成示例', content: '合成的已确认正文', author: '虚构作者', digest: '合成摘要',
  theme: 'editorial',
  coverDataUrl: `data:image/jpeg;base64,${Buffer.from('synthetic-cover').toString('base64')}`,
}

function fixture() {
  const routes = new Map<string, Parameters<RegisterRoute>[2]>()
  const wechat = { createArticleDraft: vi.fn(async () => ({ mediaId: 'synthetic-draft', imageCount: 0 })) }
  const publish = { createAttempt: vi.fn(() => ({ id: 'attempt' })), finishAttempt: vi.fn() }
  registerPublishRoutes({ wechat, publish } as unknown as ApiDeps, (path, _methods, handler) => routes.set(path, handler))
  return {
    wechat, publish,
    call: (body: unknown) => routes.get('/api/paipiange.wechat.article-draft')!(new Request('https://host.example/api/paipiange.wechat.article-draft', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })),
  }
}

describe('WeChat long-form draft route', () => {
  it('creates a draft and records only metadata, not article text or image data', async () => {
    const { call, wechat, publish } = fixture()
    const response = await call(valid)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ result: { mediaId: 'synthetic-draft', imageCount: 0 }, attemptId: 'attempt' })
    expect(wechat.createArticleDraft).toHaveBeenCalledWith(valid)
    expect(JSON.stringify(publish.createAttempt.mock.calls)).not.toContain(valid.content)
    expect(JSON.stringify(publish.createAttempt.mock.calls)).not.toContain(valid.coverDataUrl)
    expect(publish.finishAttempt).toHaveBeenCalledWith('attempt', expect.objectContaining({ status: 'success', mediaId: 'synthetic-draft' }))
  })

  it.each([
    [null, 400],
    [{ ...valid, title: ' ' }, 400],
    [{ ...valid, title: '标'.repeat(65) }, 400],
    [{ ...valid, content: ' ' }, 400],
    [{ ...valid, content: '字'.repeat(30_001) }, 413],
    [{ ...valid, theme: 'https://example.invalid/theme' }, 400],
    [{ ...valid, coverDataUrl: 'https://example.invalid/cover.jpg' }, 400],
    [{ ...valid, coverDataUrl: valid.coverDataUrl.replace('image/jpeg', 'image/png') }, 400],
  ])('rejects invalid input without calling WeChat or recording an attempt (%#)', async (body, status) => {
    const { call, wechat, publish } = fixture()
    expect((await call(body)).status).toBe(status)
    expect(wechat.createArticleDraft).not.toHaveBeenCalled()
    expect(publish.createAttempt).not.toHaveBeenCalled()
  })

  it('records a failed attempt and returns a retryable failure', async () => {
    const { call, wechat, publish } = fixture()
    wechat.createArticleDraft.mockRejectedValueOnce(new Error('合成的微信服务故障'))
    expect((await call(valid)).status).toBe(502)
    expect(publish.finishAttempt).toHaveBeenCalledWith('attempt', { status: 'failed', errorMessage: '合成的微信服务故障' })
  })
})
