import { describe, expect, it } from 'vitest'
import { createComicPdf } from './comicPdf'

describe('createComicPdf', () => {
  it('creates an A4 PDF with one image page per comic panel and valid xref offsets', () => {
    const pdf = createComicPdf([
      { jpeg: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]), width: 900, height: 1600 },
      { jpeg: Uint8Array.from([0xff, 0xd8, 0x01, 0xff, 0xd9]), width: 1200, height: 1200 },
    ], '雨天的故事')
    const raw = new TextDecoder('latin1').decode(pdf)

    expect(raw.startsWith('%PDF-1.4')).toBe(true)
    expect(raw.match(/\/Type \/Page\b/g)).toHaveLength(2)
    expect(raw).toContain('/MediaBox [0 0 595.28 841.89]')
    expect(raw).toContain('/Title <FEFF')
    expect(raw.endsWith('%%EOF\n')).toBe(true)

    const startXref = Number(raw.match(/startxref\n(\d+)\n%%EOF/)?.[1])
    expect(raw.slice(startXref)).toMatch(/^xref\n0 10\n/)
    const entries = raw.slice(startXref).split('\n').slice(3, 12)
    for (let objectId = 1; objectId <= 9; objectId += 1) {
      const offset = Number(entries[objectId - 1]?.slice(0, 10))
      expect(raw.slice(offset)).toMatch(new RegExp(`^${objectId} 0 obj\\n`))
    }
  })

  it('rejects empty or invalid page data', () => {
    expect(() => createComicPdf([], '空画册')).toThrow('没有可导出的漫画图片')
    expect(() => createComicPdf([{ jpeg: new Uint8Array(), width: 1, height: 1 }], '无效图片')).toThrow('漫画图片数据无效')
    expect(() => createComicPdf([{ jpeg: Uint8Array.of(1), width: 0, height: 1 }], '无效尺寸')).toThrow('漫画图片数据无效')
    expect(() => createComicPdf([{ jpeg: Uint8Array.of(1), width: Number.POSITIVE_INFINITY, height: 1 }], '无效尺寸')).toThrow('漫画图片数据无效')
  })
})
