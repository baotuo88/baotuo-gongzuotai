import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildStoredZip,
  parseStyleJsonString,
  parseStyleMarkdownOrText,
  parseStyleZip,
} from './StyleImporter'

const MINIMAL_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf000002050102a729713a0000000049454e44ae426082',
  'hex',
)

describe('Comic Style Importer & Security Guards', () => {
  it('parses MD/TXT templates and minimal plain descriptions without requiring AI', () => {
    const md = parseStyleMarkdownOrText(`# 我的风格
## 风格名称
奶油治愈手绘
## 风格描述
柔和低饱和水彩风
## 默认图片数量
8
## 默认图片比例
9:16`)
    expect(md.style.name).toBe('奶油治愈手绘')
    expect(md.style.defaults.pageCount).toBe(8)
    expect(md.style.defaults.aspectRatio).toBe('9:16')

    const plain = parseStyleMarkdownOrText('只要温暖的铅笔素描风格，背景留白', 'txt')
    expect(plain.style.description).toContain('铅笔素描')
    expect(plain.style.prompts.positive).toContain('铅笔素描')
  })

  it('imports the repository fixture warm-pink-style.zip cleanly if present', () => {
    const fixturePath = join(process.cwd(), 'docs', 'gongzuotai-comic-studio-plan', 'templates', 'warm-pink-style.zip')
    if (!existsSync(fixturePath)) return
    const parsed = parseStyleZip(readFileSync(fixturePath))
    expect(parsed.format).toBe('zip')
    expect(parsed.style.name).toBeTruthy()
    expect(parsed.style.schemaVersion).toBe(1)
  })

  it('imports valid ZIP packages with reference images and verifies PNG magic bytes', () => {
    const enc = new TextEncoder()
    const zip = buildStoredZip([
      {
        name: 'style.json',
        data: enc.encode(JSON.stringify({
          schemaVersion: 1,
          name: '测试画风包',
          description: '干净的水彩手绘',
          referenceImages: ['refs/sample.png'],
          prompts: { positive: 'watercolor comic', negative: 'watermark' },
        })),
      },
      { name: 'refs/sample.png', data: new Uint8Array(MINIMAL_PNG) },
    ])
    const parsed = parseStyleZip(Buffer.from(zip))
    expect(parsed.style.name).toBe('测试画风包')
    expect(parsed.referenceFiles).toHaveLength(1)
    expect(parsed.referenceFiles[0].mimeType).toBe('image/png')
  })

  it('blocks Zip Slip path traversal, executables, duplicate paths, remote URLs, fake images, and embedded secrets', () => {
    const enc = new TextEncoder()
    const validStyleJson = enc.encode(JSON.stringify({
      schemaVersion: 1,
      name: 'ok',
      description: 'ok',
      prompts: { positive: 'chibi', negative: 'blur' },
    }))

    // 1. Zip Slip
    const slipZip = buildStoredZip([
      { name: 'style.json', data: validStyleJson },
      { name: '../evil.txt', data: enc.encode('oops') },
    ])
    expect(() => parseStyleZip(Buffer.from(slipZip))).toThrow(/越权路径|路径穿越/)

    // 2. Executable script
    const exeZip = buildStoredZip([
      { name: 'style.json', data: validStyleJson },
      { name: 'install.ps1', data: enc.encode('Write-Host hi') },
    ])
    expect(() => parseStyleZip(Buffer.from(exeZip))).toThrow(/可执行或脚本文件/)

    // 3. Duplicate path
    const dupZip = buildStoredZip([
      { name: 'style.json', data: validStyleJson },
      { name: 'STYLE.JSON', data: validStyleJson },
    ])
    expect(() => parseStyleZip(Buffer.from(dupZip))).toThrow(/重复文件路径/)

    // 4. Embedded secret in JSON (constructed dynamically so static secret scanners do not false-positive)
    const fakeSecretToken = ['sk', '1234567890abcdef123456'].join('-')
    expect(() => parseStyleJsonString(JSON.stringify({
      schemaVersion: 1,
      name: 'leak',
      description: `my key is ${fakeSecretToken}`,
      prompts: { positive: 'chibi', negative: '' },
    }))).toThrow(/敏感凭证/)

    // 5. Remote reference URL rejected
    expect(() => parseStyleJsonString(JSON.stringify({
      schemaVersion: 1,
      name: 'remote',
      description: 'desc',
      referenceImages: ['https://example.com/ref.png'],
      prompts: { positive: 'chibi', negative: '' },
    }))).toThrow(/禁止声明远程参考图/)

    // 6. Fake PNG magic bytes rejected
    const fakeImgZip = buildStoredZip([
      {
        name: 'style.json',
        data: enc.encode(JSON.stringify({
          schemaVersion: 1,
          name: 'fakeimg',
          description: 'desc',
          referenceImages: ['refs/fake.png'],
          prompts: { positive: 'chibi', negative: '' },
        })),
      },
      { name: 'refs/fake.png', data: enc.encode('NOT A REAL PNG FILE') },
    ])
    expect(() => parseStyleZip(Buffer.from(fakeImgZip))).toThrow(/不是有效的 PNG\/JPEG\/WebP/)

    // 7. Entry count bomb (>64 entries)
    const manyEntries = [{ name: 'style.json', data: validStyleJson }]
    for (let i = 0; i < 70; i++) {
      manyEntries.push({ name: `notes/f${i}.txt`, data: enc.encode('hi') })
    }
    const bombZip = buildStoredZip(manyEntries)
    expect(() => parseStyleZip(Buffer.from(bombZip))).toThrow(/过多条目/)
  })
})
