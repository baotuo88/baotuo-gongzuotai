import { inflateRawSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import type { ComicAspectRatio, ComicStyleDefinition } from '../../shared/comic/types'
import { VALID_ASPECT_RATIOS } from '../../shared/comic/validation'
import type { AssetRepository } from '../storage/assetRepository'
import {
  detectEmbeddedSecret,
  detectImageMimeFromMagic,
  isAllowedReferenceImagePath,
  isDangerousFileExtension,
  isSafePackageRelativePath,
  validateStyleJson,
  type ValidatedStyleDraft,
} from './StyleValidator'
import { ComicError } from './types'

const MAX_ZIP_ENTRIES = 64
const MAX_SINGLE_ENTRY_BYTES = 10 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED_BYTES = 32 * 1024 * 1024
const MAX_COMPRESSION_RATIO = 100

export interface ZipEntry {
  name: string
  data: Buffer
}

export interface StyleImportPreview {
  format: 'md' | 'txt' | 'json' | 'zip'
  style: Omit<ComicStyleDefinition, 'id' | 'isBuiltin' | 'createdAt' | 'updatedAt'>
  warnings: string[]
  referenceFiles: Array<{ path: string; mimeType: string; sizeBytes: number; data: Buffer }>
}

/**
 * 纯 Node 安全 ZIP 解包器（支持 Stored=0 与 Deflate=8）：
 * - 防 Zip Slip（拒绝 `..`、绝对路径、盘符、反斜杠）
 * - 防符号链接（检查 UNIX externalAttr 文件类型位）
 * - 防重复路径
 * - 防压缩炸弹（条目上限、单文件上限、总解压大小上限、压缩比上限）
 * - 拒绝可执行脚本/二进制与包含密钥的文本
 */
export function extractZipSafely(zipBytes: Buffer): ZipEntry[] {
  if (zipBytes.length < 22) {
    throw new ComicError('STYLE_INVALID', 'ZIP 文件不完整或已损坏', 400)
  }

  // 从尾部向前寻找 End of Central Directory (0x06054b50)
  const searchStart = Math.max(0, zipBytes.length - 65557)
  let eocdOffset = -1
  for (let i = zipBytes.length - 22; i >= searchStart; i--) {
    if (zipBytes.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new ComicError('STYLE_INVALID', '不是有效的 ZIP 压缩包（缺少 EOCD 记录）', 400)
  }

  const totalEntries = zipBytes.readUInt16LE(eocdOffset + 10)
  const cdSize = zipBytes.readUInt32LE(eocdOffset + 12)
  const cdOffset = zipBytes.readUInt32LE(eocdOffset + 16)

  if (totalEntries === 0) {
    throw new ComicError('STYLE_INVALID', 'ZIP 风格包为空', 400)
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new ComicError('STYLE_INVALID', `ZIP 包含过多条目（${totalEntries} > ${MAX_ZIP_ENTRIES}），疑似压缩炸弹已拒绝`, 400)
  }
  if (cdOffset + cdSize > zipBytes.length) {
    throw new ComicError('STYLE_INVALID', 'ZIP 中央目录越界或文件截断', 400)
  }

  const entries: ZipEntry[] = []
  const seenNames = new Set<string>()
  let totalUncompressed = 0
  let cursor = cdOffset

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > zipBytes.length || zipBytes.readUInt32LE(cursor) !== 0x02014b50) {
      throw new ComicError('STYLE_INVALID', 'ZIP 中央目录头损坏', 400)
    }
    const method = zipBytes.readUInt16LE(cursor + 10)
    const compressedSize = zipBytes.readUInt32LE(cursor + 20)
    const uncompressedSize = zipBytes.readUInt32LE(cursor + 24)
    const nameLen = zipBytes.readUInt16LE(cursor + 28)
    const extraLen = zipBytes.readUInt16LE(cursor + 30)
    const commentLen = zipBytes.readUInt16LE(cursor + 32)
    const externalAttr = zipBytes.readUInt32LE(cursor + 38)
    const localHeaderOffset = zipBytes.readUInt32LE(cursor + 42)

    const rawName = zipBytes.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8')
    cursor += 46 + nameLen + extraLen + commentLen

    // 跳过目录条目本身，但仍检查路径安全
    const isDir = rawName.endsWith('/')
    const cleanName = isDir ? rawName.slice(0, -1) : rawName
    if (!cleanName) continue

    // 防符号链接：UNIX mode 0120000 (S_IFLNK)
    const unixMode = (externalAttr >>> 16) & 0o170000
    if (unixMode === 0o120000) {
      throw new ComicError('STYLE_INVALID', `ZIP 包含符号链接（${cleanName}），出于安全策略已拒绝`, 400)
    }

    if (!isSafePackageRelativePath(cleanName)) {
      throw new ComicError('STYLE_INVALID', `ZIP 包含非法或越权路径（${rawName}），已拦截路径穿越`, 400)
    }

    const dedupKey = cleanName.toLowerCase()
    if (seenNames.has(dedupKey)) {
      throw new ComicError('STYLE_INVALID', `ZIP 包含重复文件路径：${cleanName}`, 400)
    }
    seenNames.add(dedupKey)

    if (isDir) continue

    if (isDangerousFileExtension(cleanName)) {
      throw new ComicError('STYLE_INVALID', `ZIP 包含禁止导入的可执行或脚本文件：${cleanName}`, 400)
    }

    if (uncompressedSize > MAX_SINGLE_ENTRY_BYTES) {
      throw new ComicError('STYLE_INVALID', `ZIP 内文件 ${cleanName} 解压体积过大（超过 10MB），已拒绝`, 400)
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > MAX_COMPRESSION_RATIO) {
      throw new ComicError('STYLE_INVALID', `ZIP 内文件 ${cleanName} 压缩比异常（疑似解压炸弹），已拒绝`, 400)
    }

    if (localHeaderOffset + 30 > zipBytes.length || zipBytes.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new ComicError('STYLE_INVALID', `ZIP 本地文件头损坏：${cleanName}`, 400)
    }
    const localNameLen = zipBytes.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBytes.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > zipBytes.length) {
      throw new ComicError('STYLE_INVALID', `ZIP 数据区越界：${cleanName}`, 400)
    }

    const compressed = zipBytes.subarray(dataStart, dataEnd)
    let data: Buffer
    if (method === 0) {
      data = Buffer.from(compressed)
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: MAX_SINGLE_ENTRY_BYTES })
      } catch {
        throw new ComicError('STYLE_INVALID', `ZIP 内文件 ${cleanName} 解压失败或超过安全体积上限`, 400)
      }
    } else {
      throw new ComicError('STYLE_INVALID', `ZIP 使用了不支持的压缩算法（method=${method}）：${cleanName}`, 400)
    }

    if (data.length > MAX_SINGLE_ENTRY_BYTES) {
      throw new ComicError('STYLE_INVALID', `ZIP 内文件 ${cleanName} 实际解压体积超限`, 400)
    }
    totalUncompressed += data.length
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new ComicError('STYLE_INVALID', 'ZIP 解压后总大小超过 32MB 上限，已拒绝', 400)
    }

    entries.push({ name: cleanName, data })
  }

  return entries
}

/**
 * 解析 MD / TXT 风格模板（无需 AI 也可直接导入，支持仅填写风格描述）。
 */
export function parseStyleMarkdownOrText(content: string, format: 'md' | 'txt' = 'md'): StyleImportPreview {
  const secretHit = detectEmbeddedSecret(content)
  if (secretHit) {
    throw new ComicError('STYLE_INVALID', `导入文本包含疑似敏感凭证（${secretHit}），已拒绝`, 400)
  }
  const normalized = content.replace(/\r\n/g, '\n').trim()
  if (!normalized) {
    throw new ComicError('STYLE_INVALID', '导入内容为空，请至少填写风格描述', 400)
  }

  const sections = new Map<string, string>()
  const lines = normalized.split('\n')
  let currentKey = ''
  const bucket: string[] = []
  const flush = () => {
    if (!currentKey) return
    const val = bucket.join('\n').trim()
    if (val) sections.set(currentKey, val)
    bucket.length = 0
  }

  for (const line of lines) {
    const heading = /^##\s*(.+?)\s*$/.exec(line)
    if (heading) {
      flush()
      currentKey = heading[1].replace(/[（(].*?[)）]/g, '').trim()
      continue
    }
    if (!currentKey) {
      // 跳过一级标题与引用说明行
      if (/^#\s+/.test(line) || /^>\s*/.test(line)) continue
    }
    if (currentKey) bucket.push(line)
  }
  flush()

  // 若用户没有使用模板标题，整段纯文本作为「风格描述」直接导入。
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const val = sections.get(key)
      if (val) return val
    }
    return ''
  }

  const name = pick('风格名称', '名称', '画风名称')
  const description = pick('风格描述', '描述', '画风描述') || (sections.size === 0 ? normalized : '')
  const colors = pick('色彩要求', '配色', '色彩')
  const linesStyle = pick('线条要求', '线条')
  const characterNote = pick('人物要求', '人物', '角色要求')
  const compositionNote = pick('画面要求', '构图要求', '画面')
  const positive = pick('正向提示词', 'Positive Prompt', '英文提示词')
  const negative = pick('负向提示词', 'Negative Prompt')
  const forbidden = pick('禁止出现', '禁忌')
  const copywriting = pick('文案风格', '文案要求')
  const rawCount = Number(pick('默认图片数量', '默认张数'))
  const rawRatio = pick('默认图片比例', '默认比例')

  const warnings: string[] = []
  if (!name) warnings.push('未填写「风格名称」，已根据风格描述自动命名，保存前可修改')
  if (!positive) warnings.push('未填写英文正向提示词，将直接使用风格描述或可点「AI 优化」补全')

  const pageCount = Number.isInteger(rawCount) && rawCount >= 1 && rawCount <= 20 ? rawCount : 6
  const aspectRatio: ComicAspectRatio = (VALID_ASPECT_RATIOS as readonly string[]).includes(rawRatio)
    ? (rawRatio as ComicAspectRatio)
    : '3:4'

  const combinedDesc = [description, colors ? `色彩：${colors}` : '', linesStyle ? `线条：${linesStyle}` : '']
    .filter(Boolean)
    .join('；')

  const style: StyleImportPreview['style'] = {
    schemaVersion: 1,
    name: (name || description.replace(/\s+/g, ' ').slice(0, 20) || '未命名风格').trim(),
    description: description || combinedDesc,
    category: '导入风格',
    colors: colors || undefined,
    lines: linesStyle || undefined,
    characterProportion: characterNote || undefined,
    forbidden: forbidden || undefined,
    referenceImages: [],
    prompts: {
      positive: positive || combinedDesc || name,
      negative: negative || (forbidden ? `watermark, blurry, distorted anatomy, garbled text, ${forbidden}` : 'watermark, blurry, distorted anatomy, garbled text'),
      ...(characterNote ? { character: characterNote } : {}),
      ...(compositionNote ? { composition: compositionNote } : {}),
      ...(copywriting ? { copywriting } : {}),
    },
    defaults: {
      pageCount,
      aspectRatio,
      language: 'zh-CN',
      dialogue: true,
      characterConsistency: true,
      textPlacement: 'bottom',
    },
  }

  return { format, style, warnings, referenceFiles: [] }
}

/** 解析 JSON 风格导入。 */
export function parseStyleJsonString(content: string): StyleImportPreview {
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch {
    throw new ComicError('STYLE_INVALID', 'JSON 格式错误，请检查语法后重试', 400)
  }
  const checked = validateStyleJson(raw)
  if (!checked.ok) {
    throw new ComicError('STYLE_INVALID', checked.errors.join('；'), 400)
  }
  return {
    format: 'json',
    style: checked.data.style,
    warnings: checked.data.warnings,
    referenceFiles: [],
  }
}

/** 解析 ZIP 风格包（必须含 style.json，其他文件可选，严禁危险文件、越权路径、解压炸弹、密钥）。 */
export function parseStyleZip(zipBytes: Buffer): StyleImportPreview {
  const entries = extractZipSafely(zipBytes)
  const byPath = new Map(entries.map((e) => [e.name, e]))

  // 允许根级 style.json 或唯一顶层文件夹内的 style.json
  let styleEntry = byPath.get('style.json')
  let prefix = ''
  if (!styleEntry) {
    const candidate = entries.find((e) => e.name.endsWith('/style.json') && e.name.split('/').length === 2)
    if (candidate) {
      styleEntry = candidate
      prefix = candidate.name.slice(0, -'style.json'.length)
    }
  }
  if (!styleEntry) {
    throw new ComicError('STYLE_INVALID', 'ZIP 风格包缺少必需的 style.json 文件', 400)
  }

  // 扫描包内所有文本/JSON 文件防止泄露凭证
  for (const entry of entries) {
    if (/\.(json|md|txt|yaml|yml)$/i.test(entry.name)) {
      const secretHit = detectEmbeddedSecret(entry.data.toString('utf8'))
      if (secretHit) {
        throw new ComicError('STYLE_INVALID', `ZIP 内文件 ${entry.name} 含有疑似敏感凭证（${secretHit}），已拒绝导入`, 400)
      }
    }
  }

  let parsedRaw: unknown
  try {
    parsedRaw = JSON.parse(styleEntry.data.toString('utf8'))
  } catch {
    throw new ComicError('STYLE_INVALID', 'style.json 不是合法的 JSON', 400)
  }

  const checked = validateStyleJson(parsedRaw)
  if (!checked.ok) {
    throw new ComicError('STYLE_INVALID', checked.errors.join('；'), 400)
  }

  const validated: ValidatedStyleDraft = checked.data
  const warnings = [...validated.warnings]
  const referenceFiles: StyleImportPreview['referenceFiles'] = []

  for (const relPath of validated.style.referenceImages) {
    if (!isAllowedReferenceImagePath(relPath)) {
      throw new ComicError('STYLE_INVALID', `参考图路径不安全或格式不受支持：${relPath}`, 400)
    }
    const found = byPath.get(`${prefix}${relPath}`) ?? byPath.get(relPath)
    if (!found) {
      warnings.push(`style.json 声明的参考图未在 ZIP 中找到：${relPath}`)
      continue
    }
    const mime = detectImageMimeFromMagic(found.data)
    if (!mime) {
      throw new ComicError('STYLE_INVALID', `ZIP 中的参考图 ${relPath} 文件头不是有效的 PNG/JPEG/WebP 图片`, 400)
    }
    referenceFiles.push({
      path: relPath,
      mimeType: mime,
      sizeBytes: found.data.length,
      data: found.data,
    })
  }

  return {
    format: 'zip',
    style: validated.style,
    warnings,
    referenceFiles,
  }
}

/** 构造可分享的风格包 ZIP（默认不包含人物参考图与任何敏感信息）。 */
export function buildStyleExportZip(
  style: ComicStyleDefinition,
  assets: AssetRepository,
  includeReferenceImages = true,
): { fileName: string; data: Uint8Array } {
  const entries: Array<{ name: string; data: Uint8Array }> = []
  const exportedRefPaths: string[] = []

  if (includeReferenceImages && style.referenceAssetIds?.length) {
    let idx = 1
    for (const assetId of style.referenceAssetIds.slice(0, 5)) {
      const asset = assets.getById(assetId)
      if (!asset || asset.deletedAt || asset.privateBookId) continue
      try {
        const bytes = readFileSync(assets.resolveAbsolutePath(asset))
        const ext = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType === 'image/webp' ? 'webp' : 'png'
        const rel = `refs/ref-${String(idx++).padStart(2, '0')}.${ext}`
        exportedRefPaths.push(rel)
        entries.push({ name: rel, data: new Uint8Array(bytes) })
      } catch {
        // 跳过不可读素材，不中断导出
      }
    }
  }

  const manifest = {
    schemaVersion: 1,
    name: style.name,
    description: style.description,
    category: style.category,
    colors: style.colors,
    lines: style.lines,
    characterProportion: style.characterProportion,
    forbidden: style.forbidden,
    referenceImages: exportedRefPaths,
    prompts: style.prompts,
    defaults: style.defaults,
  }

  const encoder = new TextEncoder()
  entries.unshift({
    name: 'style.json',
    data: encoder.encode(JSON.stringify(manifest, null, 2)),
  })
  entries.push({
    name: 'README.txt',
    data: encoder.encode(`拍片哥工作台手绘漫画风格包：${style.name}\n导入方式：在「手绘漫画 → 画风 → 导入风格」中上传本 ZIP 文件。\n`),
  })

  const safeName = style.name.replace(/[\\/:*?"<>|#\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'comic-style'
  return {
    fileName: `${safeName}-style.zip`,
    data: buildStoredZip(entries),
  }
}

/** 轻量无依赖 ZIP 打包器（UTF-8 文件名 + CRC32）。 */
export function buildStoredZip(entries: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  const encoder = new TextEncoder()
  const now = new Date()
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff
  let offset = 0

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const crc = crc32(entry.data)

    const local = new Uint8Array(30)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true)
    lv.setUint16(8, 0, true)
    lv.setUint16(10, dosTime, true)
    lv.setUint16(12, dosDate, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, entry.data.byteLength, true)
    lv.setUint32(22, entry.data.byteLength, true)
    lv.setUint16(26, nameBytes.byteLength, true)
    chunks.push(local, nameBytes, entry.data)

    const cd = new Uint8Array(46)
    const cv = new DataView(cd.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint16(12, dosTime, true)
    cv.setUint16(14, dosDate, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, entry.data.byteLength, true)
    cv.setUint32(24, entry.data.byteLength, true)
    cv.setUint16(28, nameBytes.byteLength, true)
    cv.setUint32(42, offset, true)
    central.push(cd, nameBytes)

    offset += 30 + nameBytes.byteLength + entry.data.byteLength
  }

  const centralStart = offset
  let centralSize = 0
  for (const c of central) centralSize += c.byteLength
  chunks.push(...central)

  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, centralStart, true)
  chunks.push(eocd)

  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0)
  const out = new Uint8Array(total)
  let pos = 0
  for (const c of chunks) {
    out.set(c, pos)
    pos += c.byteLength
  }
  return out
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < data.byteLength; i++) {
    crc ^= data[i]
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}
