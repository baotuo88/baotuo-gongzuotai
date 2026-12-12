export interface ComicPdfPage {
  jpeg: Uint8Array
  width: number
  height: number
}

const PAGE_WIDTH = 595.28
const PAGE_HEIGHT = 841.89
const PAGE_MARGIN = 28.35
const encoder = new TextEncoder()

class PdfByteWriter {
  private readonly chunks: Uint8Array[] = []
  private length = 0

  get byteLength(): number {
    return this.length
  }

  writeText(value: string): void {
    this.writeBytes(encoder.encode(value))
  }

  writeBytes(value: Uint8Array): void {
    this.chunks.push(value)
    this.length += value.byteLength
  }

  toUint8Array(): Uint8Array {
    const result = new Uint8Array(this.length)
    let offset = 0
    for (const chunk of this.chunks) {
      result.set(chunk, offset)
      offset += chunk.byteLength
    }
    return result
  }
}

export function createComicPdf(pages: ComicPdfPage[], title: string): Uint8Array {
  if (!pages.length) throw new Error('没有可导出的漫画图片')
  for (const page of pages) {
    if (!page.jpeg.length || !Number.isFinite(page.width) || !Number.isFinite(page.height) || page.width <= 0 || page.height <= 0) {
      throw new Error('漫画图片数据无效，无法生成 PDF')
    }
  }

  const pageObjectIds = pages.map((_, index) => 3 + index * 3)
  const infoObjectId = 3 + pages.length * 3
  const objectCount = infoObjectId
  const writer = new PdfByteWriter()
  const offsets = new Array<number>(objectCount + 1).fill(0)

  writer.writeText('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')

  writeObject(writer, offsets, 1, '<< /Type /Catalog /Pages 2 0 R /PageMode /UseNone >>')
  const kids = pageObjectIds.map((id) => `${id} 0 R`).join(' ')
  writeObject(writer, offsets, 2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`)

  pages.forEach((page, index) => {
    const pageObjectId = pageObjectIds[index]
    const imageObjectId = pageObjectId + 1
    const contentObjectId = pageObjectId + 2
    const imageName = `ComicPage${index + 1}`
    const availableWidth = PAGE_WIDTH - PAGE_MARGIN * 2
    const availableHeight = PAGE_HEIGHT - PAGE_MARGIN * 2
    const scale = Math.min(availableWidth / page.width, availableHeight / page.height)
    const imageWidth = page.width * scale
    const imageHeight = page.height * scale
    const x = (PAGE_WIDTH - imageWidth) / 2
    const y = (PAGE_HEIGHT - imageHeight) / 2
    const content = `q\n${imageWidth.toFixed(3)} 0 0 ${imageHeight.toFixed(3)} ${x.toFixed(3)} ${y.toFixed(3)} cm\n/${imageName} Do\nQ\n`
    const contentBytes = encoder.encode(content)

    writeObject(
      writer,
      offsets,
      pageObjectId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /ProcSet [/PDF /ImageC] /XObject << /${imageName} ${imageObjectId} 0 R >> >> /Contents ${contentObjectId} 0 R >>`,
    )
    writeStreamObject(writer, offsets, imageObjectId,
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.byteLength} >>`,
      page.jpeg,
    )
    writeStreamObject(writer, offsets, contentObjectId, `<< /Length ${contentBytes.byteLength} >>`, contentBytes)
  })

  const titleHex = encodePdfText(title)
  writeObject(writer, offsets, infoObjectId, `<< /Title <${titleHex}> /Creator (Paipiange Web) >>`)

  const xrefOffset = writer.byteLength
  writer.writeText(`xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`)
  for (let objectId = 1; objectId <= objectCount; objectId += 1) {
    writer.writeText(`${String(offsets[objectId]).padStart(10, '0')} 00000 n \n`)
  }
  writer.writeText(`trailer\n<< /Size ${objectCount + 1} /Root 1 0 R /Info ${infoObjectId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)
  return writer.toUint8Array()
}

function encodePdfText(value: string): string {
  const bytes = [0xfe, 0xff]
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    bytes.push(code >> 8, code & 0xff)
  }
  return bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()
}

function writeObject(writer: PdfByteWriter, offsets: number[], objectId: number, body: string): void {
  offsets[objectId] = writer.byteLength
  writer.writeText(`${objectId} 0 obj\n${body}\nendobj\n`)
}

function writeStreamObject(
  writer: PdfByteWriter,
  offsets: number[],
  objectId: number,
  dictionary: string,
  data: Uint8Array,
): void {
  offsets[objectId] = writer.byteLength
  writer.writeText(`${objectId} 0 obj\n${dictionary}\nstream\n`)
  writer.writeBytes(data)
  writer.writeText('\nendstream\nendobj\n')
}
