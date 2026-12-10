import { describe, expect, it } from 'vitest'
import { isStorybookRequest, normalizeTaskOrigin } from './taskOrigin'

describe('normalizeTaskOrigin', () => {
  it('keeps safe resume state and strips credentials or embedded image data', () => {
    expect(normalizeTaskOrigin({
      kind: 'template',
      id: 'comic-template',
      label: 'Q 版情侣漫画',
      state: {
        values: { theme: '开心' },
        apiKey: 'must-not-be-recorded',
        image: 'data:image/png;base64,abc',
      },
    })).toEqual({
      kind: 'template',
      id: 'comic-template',
      label: 'Q 版情侣漫画',
      state: { values: { theme: '开心' } },
    })
  })

  it('keeps only storybook target identifiers, never names, photos or prose', () => {
    expect(normalizeTaskOrigin({ kind: 'storybook', id: 'book-1', label: 'private-nickname', state: { pageId: 'page-1', operation: 'illustration', planRevision: 2, characterVersion: 1, targetVersion: 3, nickname: 'private-name', text: 'private-story', reference: 'data:image/png;base64,AAAA', apiKey: 'private-key' } })).toEqual({ kind: 'storybook', id: 'book-1', label: '专属童话书', state: { pageId: 'page-1', operation: 'illustration', planRevision: 2, characterVersion: 1, targetVersion: 3 } })
    expect(normalizeTaskOrigin({ kind: 'storybook', id: '../private' })).toBeUndefined()
    expect(isStorybookRequest({ clientRequestId: 'storybook:book-1:test' })).toBe(true)
    expect(isStorybookRequest({ origin: { kind: 'storybook' } })).toBe(true)
    expect(isStorybookRequest({ clientRequestId: 'ordinary' })).toBe(false)
  })

  it('rejects unsupported origins', () => {
    expect(normalizeTaskOrigin({ kind: 'unknown', id: 'x' })).toBeUndefined()
    expect(normalizeTaskOrigin({ kind: 'studio', id: '' })).toBeUndefined()
  })
})
