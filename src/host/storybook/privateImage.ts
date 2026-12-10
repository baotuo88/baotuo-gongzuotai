import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { StorybookError } from '../../shared/storybook/types'
import { findFfmpeg } from '../videogen/encoder'

const MAX_BYTES = 10 * 1024 * 1024
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
interface DecodedImage {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  toPNG(): Buffer
}
export type ImageDecoder = (data: Buffer) => DecodedImage

function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG) || bytes.toString('ascii', 12, 16) !== 'IHDR') return null
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

function dimensions(bytes: Buffer, mime: string): { width: number; height: number } {
  if (mime === 'image/png') {
    const size = pngSize(bytes)
    if (size) return size
  }
  if (mime === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2
    while (pos + 4 <= bytes.length) {
      if (bytes[pos++] !== 0xff) break
      while (bytes[pos] === 0xff) pos++
      const marker = bytes[pos++]
      if (marker === 0xda || marker === 0xd9) break
      const length = bytes.readUInt16BE(pos)
      if (length < 2 || pos + length > bytes.length) break
      if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) return { width: bytes.readUInt16BE(pos + 5), height: bytes.readUInt16BE(pos + 3) }
      pos += length
    }
  }
  if (mime === 'image/webp' && bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const type = bytes.toString('ascii', 12, 16)
    if (type === 'VP8X' && !(bytes[20] & 2)) return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) }
    if (type === 'VP8 ' && bytes.subarray(23, 26).equals(Buffer.from([0x9d, 1, 0x2a]))) return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
    if (type === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 }
    }
  }
  throw new StorybookError('图片签名或格式无效，请使用静态 PNG、JPEG 或 WebP')
}

function extForMime(mime: string): string {
  if (mime === 'image/jpeg') return '.jpg'
  if (mime === 'image/webp') return '.webp'
  return '.png'
}

function wrapDecodedPng(pngBytes: Buffer): DecodedImage {
  const size = pngSize(pngBytes)
  if (!size || !size.width || !size.height) {
    return { isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }), toPNG: () => Buffer.alloc(0) }
  }
  return {
    isEmpty: () => false,
    getSize: () => size,
    toPNG: () => pngBytes,
  }
}

/** Re-encode pixels to a fresh metadata-free PNG via local ffmpeg (supports PNG/JPEG/WebP). */
function decodeWithFfmpeg(bytes: Buffer, mime: string): DecodedImage | null {
  let ffmpegBin: string
  try {
    ffmpegBin = findFfmpeg().ffmpeg
  } catch {
    return null
  }
  const workDir = mkdtempSync(join(tmpdir(), 'paipiange-img-clean-'))
  const inPath = join(workDir, `in${extForMime(mime)}`)
  const outPath = join(workDir, 'out.png')
  try {
    writeFileSync(inPath, bytes)
    execFileSync(
      ffmpegBin,
      ['-v', 'error', '-y', '-i', inPath, '-frames:v', '1', '-map_metadata', '-1', '-c:v', 'png', outPath],
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 25_000, windowsHide: true },
    )
    if (!existsSync(outPath)) return null
    return wrapDecodedPng(readFileSync(outPath))
  } catch {
    return null
  } finally {
    try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

/** Windows fallback when ffmpeg is absent: redraw pixels onto a clean System.Drawing Bitmap (PNG/JPEG). */
function decodeWithWindowsDrawing(bytes: Buffer, mime: string): DecodedImage | null {
  if (process.platform !== 'win32' || mime === 'image/webp') return null
  const workDir = mkdtempSync(join(tmpdir(), 'paipiange-img-win-'))
  const inPath = join(workDir, `in${extForMime(mime)}`)
  const outPath = join(workDir, 'out.png')
  const script = [
    'Add-Type -AssemblyName System.Drawing',
    '$inPath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:SB_IMG_IN))',
    '$outPath = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:SB_IMG_OUT))',
    '$src = [System.Drawing.Image]::FromFile($inPath)',
    'try {',
    '  $bmp = New-Object System.Drawing.Bitmap($src.Width, $src.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)',
    '  try {',
    '    $g = [System.Drawing.Graphics]::FromImage($bmp)',
    '    try { $g.DrawImage($src, 0, 0, $src.Width, $src.Height) } finally { $g.Dispose() }',
    '    $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)',
    '  } finally { $bmp.Dispose() }',
    '} finally { $src.Dispose() }',
  ].join('; ')
  try {
    writeFileSync(inPath, bytes)
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        stdio: ['ignore', 'ignore', 'pipe'],
        timeout: 25_000,
        windowsHide: true,
        env: {
          ...process.env,
          SB_IMG_IN: Buffer.from(inPath, 'utf8').toString('base64'),
          SB_IMG_OUT: Buffer.from(outPath, 'utf8').toString('base64'),
        },
      },
    )
    if (!existsSync(outPath)) return null
    return wrapDecodedPng(readFileSync(outPath))
  } catch {
    return null
  } finally {
    try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

function resolveDefaultDecoder(mime: string): ImageDecoder | null {
  try {
    const electron = createRequire(import.meta.url)('electron') as { nativeImage?: { createFromBuffer: ImageDecoder } }
    if (electron.nativeImage?.createFromBuffer) return electron.nativeImage.createFromBuffer
  } catch { /* Harness Host runs in a pure Node process without electron.nativeImage. */ }
  return (data: Buffer) => {
    const viaFfmpeg = decodeWithFfmpeg(data, mime)
    if (viaFfmpeg) return viaFfmpeg
    const viaWin = decodeWithWindowsDrawing(data, mime)
    if (viaWin) return viaWin
    throw new StorybookError('无法净化图片：未检测到 ffmpeg 或可用的系统图像解码器', 422)
  }
}

export function sanitizeStorybookImage(dataUrl: unknown, decode?: ImageDecoder) {
  if (typeof dataUrl !== 'string' || dataUrl.length > Math.ceil(MAX_BYTES * 4 / 3) + 100) throw new StorybookError('图片不得超过 10MB', 413)
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl)
  if (!match) throw new StorybookError('只接受 PNG、JPEG 或 WebP 图片，不接受链接或 SVG')
  const mime = match[1]
  const bytes = Buffer.from(match[2], 'base64')
  if (!bytes.length || bytes.length > MAX_BYTES) throw new StorybookError('图片不得超过 10MB', 413)
  const size = dimensions(bytes, mime)
  if (!size.width || !size.height || Math.max(size.width, size.height) > 4096 || size.width * size.height > 16_777_216) throw new StorybookError('图片长边不得超过 4096 像素', 413)
  const decoder = decode ?? resolveDefaultDecoder(mime)
  if (!decoder) throw new StorybookError('无法净化图片：未检测到可用的图像解码器', 422)
  const image = decoder(bytes)
  const decodedSize = image.getSize()
  const exactMatch = decodedSize.width === size.width && decodedSize.height === size.height
  // Phone JPEGs with EXIF orientation 6/8 auto-rotate 90° during pixel decode.
  const rotatedJpegMatch = mime === 'image/jpeg' && decodedSize.width === size.height && decodedSize.height === size.width
  if (image.isEmpty() || (!exactMatch && !rotatedJpegMatch)) throw new StorybookError('图片解码失败或尺寸不一致')
  const data = image.toPNG()
  if (!data.subarray(0, 8).equals(PNG) || data.length > 64 * 1024 * 1024) throw new StorybookError('图片转换失败或解码数据过大', 413)
  return { data, mimeType: 'image/png', width: decodedSize.width, height: decodedSize.height }
}
