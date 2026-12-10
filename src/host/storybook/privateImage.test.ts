import { describe, expect, it, vi } from 'vitest'
import { sanitizeStorybookImage } from './privateImage'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lN8AAAAASUVORK5CYII=', 'base64')
const url = (bytes: Buffer) => `data:image/png;base64,${bytes.toString('base64')}`

describe('private photo boundaries (explicit mock decoder)', () => {
  it('rejects URLs, SVG, MIME spoofing, oversized bytes and excessive dimensions before decoding', () => {
    const decode = vi.fn()
    for (const input of ['https://example.invalid/photo.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,YWJj', 'data:image/png;base64,' + 'a'.repeat(14 * 1024 * 1024)]) expect(() => sanitizeStorybookImage(input, decode)).toThrow()
    const giant = Buffer.from(PNG)
    giant.writeUInt32BE(100_000, 16)
    expect(() => sanitizeStorybookImage(url(giant), decode)).toThrow('4096')
    expect(decode).not.toHaveBeenCalled()
  })

  it('only persists decoder-reencoded pixels, not original metadata', () => {
    const source = Buffer.concat([PNG, Buffer.from('EXIF GPS private metadata')])
    const decode = vi.fn(() => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), toPNG: () => PNG }))
    const result = sanitizeStorybookImage(url(source), decode)
    expect(result.data).toEqual(PNG)
    expect(result.data.includes(Buffer.from('GPS'))).toBe(false)
    expect(result).toMatchObject({ width: 1, height: 1, mimeType: 'image/png' })
  })

  it('rejects failed decoding and decoded/header dimension discrepancies', () => {
    const decode = () => ({ isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }), toPNG: () => PNG })
    expect(() => sanitizeStorybookImage(url(PNG), decode)).toThrow('解码失败')
  })

  it('sanitizes PNG in pure Node Host (without Electron nativeImage) and strips appended EXIF/GPS metadata', () => {
    const source = Buffer.concat([PNG, Buffer.from('EXIF GPS private location data')])
    const result = sanitizeStorybookImage(url(source))
    expect(result.mimeType).toBe('image/png')
    expect(result.width).toBe(1)
    expect(result.height).toBe(1)
    expect(result.data.subarray(0, 8).equals(PNG.subarray(0, 8))).toBe(true)
    expect(result.data.includes(Buffer.from('GPS'))).toBe(false)
    expect(result.data.includes(Buffer.from('EXIF'))).toBe(false)
  })
})
