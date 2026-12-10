import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computePageTypography, resolveLayoutSpec } from '../../shared/storybook/layout'
import {
  StorybookError,
  type StorybookExportFormat,
  type StorybookExportRecord,
  type StorybookExportVariant,
  type StorybookLayoutId,
  type StorybookPageRecord,
  type StorybookRecord,
} from '../../shared/storybook/types'
import type { AssetRepository } from '../storage/assetRepository'
import type { ExportService } from '../storage/exportService'
import type { StoragePaths } from '../storage/paths'
import { resolvePrivatePath } from '../storage/paths'
import type { StorybookRepository } from '../storage/StorybookRepository'
import { createBrowserWebSocket, type BrowserWebSocket } from '../lib/cdp-websocket'

const MAX_ZIP_TOTAL_BYTES = 200 * 1024 * 1024
const PDF_TIMEOUT_MS = 60_000
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export interface StorybookPdfEngine {
  renderHtmlToPdf(options: {
    html: string
    widthMm: number
    heightMm: number
    fontFiles?: Map<string, Buffer>
    timeoutMs?: number
  }): Promise<Buffer>
  renderHtmlToPageImages?(options: {
    html: string
    widthMm: number
    heightMm: number
    fontFiles?: Map<string, Buffer>
    timeoutMs?: number
    deviceScaleFactor?: number
  }): Promise<Buffer[]>
}

export interface StorybookExportOptions {
  format: StorybookExportFormat
  variant?: StorybookExportVariant
  layout?: StorybookLayoutId
  allowDraft?: boolean
  /** Optional bilingual data (used in P2 bilingual PDF / offline narrated ZIP). */
  bilingual?: {
    mode: 'source' | 'en-US' | 'bilingual'
    translations: Map<string, { title: string; text: string }>
    audioByPage?: Map<string, Array<{ language: string; mimeType: string; data: Buffer; durationMs: number }>>
  }
}

export interface PdfBrowserInfo {
  path: string
  label: string
}

export function findPdfBrowser(): PdfBrowserInfo | null {
  const candidates: PdfBrowserInfo[] = [
    { path: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', label: 'Microsoft Edge' },
    { path: 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', label: 'Microsoft Edge' },
    { path: 'C:/Program Files/Google/Chrome/Application/chrome.exe', label: 'Google Chrome' },
    { path: 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', label: 'Google Chrome' },
    { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', label: 'Google Chrome' },
    { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', label: 'Microsoft Edge' },
    { path: '/usr/bin/google-chrome', label: 'Google Chrome' },
    { path: '/usr/bin/chromium', label: 'Chromium' },
    { path: '/usr/bin/chromium-browser', label: 'Chromium' },
    { path: '/usr/bin/microsoft-edge', label: 'Microsoft Edge' },
  ]
  for (const c of candidates) {
    if (existsSync(c.path)) return c
  }
  return null
}

function loadBundledOflFonts(): Map<string, Buffer> {
  const fonts = new Map<string, Buffer>()
  const moduleDir = dirname(fileURLToPath(import.meta.url))
  const searchDirs = [
    process.env.PAIPIANGE_FONTS_DIR?.trim() || '',
    join(moduleDir, '../videoEngine/packages/shared/fonts'),
    join(moduleDir, 'videoEngine/packages/shared/fonts'),
    join(process.cwd(), 'src/host/videoEngine/packages/shared/fonts'),
    join(process.cwd(), 'lib/videoEngine/packages/shared/fonts'),
  ].filter(Boolean)
  const files = ['NotoSansSC-VF.woff2', 'SourceHanSerifSC-Heavy.woff2']
  for (const dir of searchDirs) {
    for (const file of files) {
      if (fonts.has(file)) continue
      const full = join(dir, file)
      if (existsSync(full)) {
        try { fonts.set(file, readFileSync(full)) } catch { /* ignore */ }
      }
    }
  }
  return fonts
}

class MinimalCdpClient {
  private ws: BrowserWebSocket
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
  private ready: Promise<void>

  constructor(wsUrl: string) {
    this.ws = createBrowserWebSocket(wsUrl)
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve())
      this.ws.addEventListener('error', (err) => reject(err))
    })
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; error?: { message?: string }; result?: unknown }
      if (msg.id != null && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!
        this.pending.delete(msg.id)
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'))
        else entry.resolve(msg.result)
      }
    })
  }

  async send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    await this.ready
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  close() {
    try { this.ws.close() } catch { /* ignore */ }
  }
}

export class HeadlessChromiumPdfEngine implements StorybookPdfEngine {
  private async withRenderedPage<T>(
    options: {
      html: string
      fontFiles?: Map<string, Buffer>
      timeoutMs?: number
      viewport?: { width: number; height: number; deviceScaleFactor: number }
      purposeLabel: string
    },
    callback: (cdp: MinimalCdpClient, deadline: number) => Promise<T>,
  ): Promise<T> {
    const browser = findPdfBrowser()
    if (!browser) {
      throw new StorybookError(`未检测到可用的 Edge/Chrome 无头浏览器，无法生成${options.purposeLabel}；请安装 Microsoft Edge 或 Google Chrome`, 422, 'storybook_pdf_engine_missing')
    }
    const timeoutMs = options.timeoutMs ?? PDF_TIMEOUT_MS
    const userDataDir = mkdtempSync(join(tmpdir(), 'paipiange-pdf-'))
    const htmlBuf = Buffer.from(options.html, 'utf8')
    let server: Server | null = null
    let proc: ChildProcess | null = null
    let cdp: MinimalCdpClient | null = null

    try {
      const port = await new Promise<number>((resolve, reject) => {
        server = createServer((req, res) => {
          const path = (req.url ?? '/').split('?')[0]
          if (req.method === 'GET' && path === '/') {
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Content-Length': htmlBuf.byteLength,
              'Content-Security-Policy': "default-src 'none'; img-src data:; font-src 'self' data:; style-src 'unsafe-inline'; script-src 'none';",
              'X-Content-Type-Options': 'nosniff',
            })
            res.end(htmlBuf)
            return
          }
          if (req.method === 'GET' && path.startsWith('/fonts/')) {
            const name = path.slice('/fonts/'.length)
            const data = options.fontFiles?.get(name)
            if (data) {
              res.writeHead(200, { 'Content-Type': 'font/woff2', 'Content-Length': data.byteLength })
              res.end(data)
              return
            }
          }
          res.writeHead(404)
          res.end()
        })
        server.on('error', reject)
        server.listen(0, '127.0.0.1', () => {
          resolve((server!.address() as { port: number }).port)
        })
      })

      proc = spawn(
        browser.path,
        [
          '--headless=new',
          '--remote-debugging-port=0',
          `--user-data-dir=${userDataDir}`,
          '--no-sandbox',
          '--disable-gpu',
          '--disable-extensions',
          '--disable-background-networking',
          '--disable-sync',
          '--metrics-recording-only',
          '--mute-audio',
          '--hide-scrollbars',
          'about:blank',
        ],
        { stdio: 'ignore', windowsHide: true },
      )

      const deadline = Date.now() + timeoutMs
      const portFile = join(userDataDir, 'DevToolsActivePort')
      let devPort = -1
      while (Date.now() < deadline) {
        if (existsSync(portFile)) {
          const first = readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0]
          if (first && Number(first) > 0) { devPort = Number(first); break }
        }
        await new Promise((r) => setTimeout(r, 80))
      }
      if (devPort <= 0) throw new StorybookError('无头渲染浏览器启动超时', 502, 'storybook_pdf_timeout')

      let wsUrl = ''
      while (Date.now() < deadline && !wsUrl) {
        try {
          const res = await fetch(`http://127.0.0.1:${devPort}/json/list`, { signal: AbortSignal.timeout(3000) })
          const list = (await res.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>
          const target = list.find((item) => item.type === 'page')
          if (target?.webSocketDebuggerUrl) wsUrl = target.webSocketDebuggerUrl
        } catch { /* retry */ }
        if (!wsUrl) await new Promise((r) => setTimeout(r, 80))
      }
      if (!wsUrl) throw new StorybookError('无法连接无头渲染浏览器调试通道', 502, 'storybook_pdf_timeout')

      cdp = new MinimalCdpClient(wsUrl)
      await cdp.send('Page.enable')
      if (options.viewport) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: options.viewport.width,
          height: options.viewport.height,
          deviceScaleFactor: options.viewport.deviceScaleFactor,
          mobile: false,
        })
      }
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` })

      // Wait for DOM complete, all images decoded, and fonts ready.
      while (Date.now() < deadline) {
        const readyCheck = await cdp.send<{ result?: { value?: boolean } }>('Runtime.evaluate', {
          expression: `(async () => {
            if (document.readyState !== 'complete') return false;
            try { await document.fonts.ready; } catch {}
            const imgs = [...document.images];
            for (const img of imgs) {
              if (!img.complete) return false;
            }
            return true;
          })()`,
          awaitPromise: true,
          returnByValue: true,
        })
        if (readyCheck.result?.value === true) break
        await new Promise((r) => setTimeout(r, 100))
      }
      if (Date.now() >= deadline) throw new StorybookError(`${options.purposeLabel}页面资源加载超时`, 502, 'storybook_pdf_timeout')

      return await callback(cdp, deadline)
    } finally {
      cdp?.close()
      if (proc) {
        try { proc.kill() } catch { /* ignore */ }
      }
      if (server) {
        try { (server as Server).close() } catch { /* ignore */ }
      }
      try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }

  async renderHtmlToPdf(options: {
    html: string
    widthMm: number
    heightMm: number
    fontFiles?: Map<string, Buffer>
    timeoutMs?: number
  }): Promise<Buffer> {
    return this.withRenderedPage(
      { html: options.html, fontFiles: options.fontFiles, timeoutMs: options.timeoutMs, purposeLabel: 'PDF' },
      async (cdp) => {
        const mmToInch = (mm: number) => Number((mm / 25.4).toFixed(4))
        const printed = await cdp.send<{ data?: string }>('Page.printToPDF', {
          landscape: false,
          displayHeaderFooter: false,
          printBackground: true,
          preferCSSPageSize: true,
          paperWidth: mmToInch(options.widthMm),
          paperHeight: mmToInch(options.heightMm),
          marginTop: 0,
          marginBottom: 0,
          marginLeft: 0,
          marginRight: 0,
        })
        if (!printed.data) throw new StorybookError('PDF 渲染器未返回有效数据', 502, 'storybook_pdf_empty')
        const pdf = Buffer.from(printed.data, 'base64')
        if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
          throw new StorybookError('PDF 产物头签名无效', 502, 'storybook_pdf_invalid')
        }
        return pdf
      },
    )
  }

  async renderHtmlToPageImages(options: {
    html: string
    widthMm: number
    heightMm: number
    fontFiles?: Map<string, Buffer>
    timeoutMs?: number
    deviceScaleFactor?: number
  }): Promise<Buffer[]> {
    const cssWidth = Math.ceil((options.widthMm * 96) / 25.4)
    const cssHeight = Math.ceil((options.heightMm * 96) / 25.4)
    const scale = options.deviceScaleFactor ?? 2
    return this.withRenderedPage(
      {
        html: options.html,
        fontFiles: options.fontFiles,
        timeoutMs: options.timeoutMs,
        viewport: { width: cssWidth, height: cssHeight, deviceScaleFactor: scale },
        purposeLabel: '带文字页面图片',
      },
      async (cdp, deadline) => {
        const rectsEval = await cdp.send<{ result?: { value?: Array<{ x: number; y: number; width: number; height: number }> } }>('Runtime.evaluate', {
          expression: `Array.from(document.querySelectorAll('.sb-page')).map((el) => {
            const r = el.getBoundingClientRect();
            return { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
          })`,
          returnByValue: true,
        })
        const rects = rectsEval.result?.value ?? []
        if (!rects.length) {
          throw new StorybookError('未能识别绘本页面元素，无法渲染带文字图片', 502, 'storybook_page_images_empty')
        }
        const images: Buffer[] = []
        for (const rect of rects) {
          if (Date.now() >= deadline) {
            throw new StorybookError('带文字页面图片渲染超时', 502, 'storybook_pdf_timeout')
          }
          if (rect.width <= 0 || rect.height <= 0) {
            throw new StorybookError('绘本页面渲染尺寸无效', 502, 'storybook_page_images_invalid')
          }
          const shot = await cdp.send<{ data?: string }>('Page.captureScreenshot', {
            format: 'png',
            captureBeyondViewport: true,
            clip: {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
              scale: 1,
            },
          })
          if (!shot.data) {
            throw new StorybookError('页面图片渲染器未返回有效数据', 502, 'storybook_page_images_empty')
          }
          const png = Buffer.from(shot.data, 'base64')
          if (!png.subarray(0, 8).equals(PNG_SIGNATURE)) {
            throw new StorybookError('渲染的 PNG 图片头签名无效', 502, 'storybook_page_images_invalid')
          }
          images.push(png)
        }
        return images
      },
    )
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function sanitizeExportFileName(value: string): string {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|#]+/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
  return cleaned || 'storybook'
}

export function extensionFromMime(mimeType: string): string {
  const lower = mimeType.toLowerCase()
  if (lower === 'image/png') return '.png'
  if (lower === 'image/jpeg' || lower === 'image/jpg') return '.jpg'
  if (lower === 'image/webp') return '.webp'
  if (lower === 'audio/mpeg' || lower === 'audio/mp3') return '.mp3'
  if (lower === 'audio/wav' || lower === 'audio/x-wav') return '.wav'
  return '.bin'
}

interface SnapshotPage {
  page: StorybookPageRecord
  imageData: Buffer | null
  imageMime: string | null
  relativeImagePath: string | null
  translatedTitle?: string
  translatedText?: string
  audioEntries: Array<{ language: string; relativePath: string; mimeType: string; data: Buffer; durationMs: number }>
}

export function buildStorybookMarkdown(
  book: StorybookRecord,
  pages: readonly SnapshotPage[],
  bilingualMode: 'source' | 'en-US' | 'bilingual' = 'source',
): string {
  const lines: string[] = [
    `# ${book.title || `${book.settings.protagonistName}的童话书`}`,
    '',
    `- 主角：${book.settings.protagonistName}`,
    `- 适龄：${book.settings.ageBand}`,
    `- 主题：${book.settings.theme === 'custom' ? book.settings.customTheme : book.settings.theme}`,
    `- 画风：${book.settings.style}`,
    '',
  ]
  for (const item of pages) {
    const label = item.page.pageNo === 0 ? '封面' : `第 ${item.page.pageNo} 页`
    const primaryTitle = bilingualMode === 'en-US' && item.translatedTitle ? item.translatedTitle : item.page.title
    lines.push(`## ${label} · ${primaryTitle}`, '')
    if (bilingualMode === 'en-US' && item.translatedText) {
      lines.push(item.translatedText, '')
    } else if (bilingualMode === 'bilingual' && item.translatedText) {
      lines.push(item.page.text, '', item.translatedText, '')
    } else {
      lines.push(item.page.text, '')
    }
  }
  return lines.join('\n')
}

export function buildStorybookHtml(options: {
  book: StorybookRecord
  pages: readonly SnapshotPage[]
  layoutId?: StorybookLayoutId
  mode: 'pdf' | 'page-images' | 'standalone' | 'zip-static' | 'zip-interactive'
  bilingualMode?: 'source' | 'en-US' | 'bilingual'
  useLoopbackFonts?: boolean
}): string {
  const { book, pages, mode, bilingualMode = 'source', useLoopbackFonts = false } = options
  const spec = resolveLayoutSpec(options.layoutId ?? book.settings.pageLayout)
  const bookTitle = book.title || `${book.settings.protagonistName}的童话书`
  const fontFaceCss = useLoopbackFonts
    ? `@font-face { font-family: 'StorybookSans'; src: url('/fonts/NotoSansSC-VF.woff2') format('woff2'); font-weight: 100 900; font-display: block; }
       @font-face { font-family: 'StorybookSerif'; src: url('/fonts/SourceHanSerifSC-Heavy.woff2') format('woff2'); font-weight: 700 900; font-display: block; }`
    : ''

  const imageHeightPct = Math.round(spec.imageHeightRatio * 100)
  const pageHtmlList = pages.map((item) => {
    const isCover = item.page.pageNo === 0
    const secondary = bilingualMode === 'bilingual' ? item.translatedText : undefined
    const typo = computePageTypography(item.page, book.settings.ageBand, spec.id, secondary)
    const imgSrc = mode === 'zip-static' || mode === 'zip-interactive'
      ? item.relativeImagePath
      : (item.imageData && item.imageMime ? `data:${item.imageMime};base64,${item.imageData.toString('base64')}` : null)

    const displayTitle = bilingualMode === 'en-US' && item.translatedTitle ? item.translatedTitle : item.page.title
    const displaySubTitle = bilingualMode === 'bilingual' && item.translatedTitle ? item.translatedTitle : ''
    const displayBody = bilingualMode === 'en-US' && item.translatedText ? item.translatedText : item.page.text
    const displayEnBody = bilingualMode === 'bilingual' && item.translatedText ? item.translatedText : ''

    const audioHtml = mode === 'zip-interactive' && item.audioEntries.length > 0
      ? `<div class="sb-audio-bar">${item.audioEntries.map((a) => `<div class="sb-audio-item" data-lang="${escapeHtml(a.language)}"><span>${escapeHtml(a.language === 'en-US' ? 'English' : '中文朗读')}</span><audio controls preload="none" src="${escapeHtml(a.relativePath)}"></audio></div>`).join('')}</div>`
      : ''

    return `<section class="sb-page${isCover ? ' sb-cover' : ''}" data-page-no="${item.page.pageNo}" aria-label="${escapeHtml(isCover ? '封面' : `第 ${item.page.pageNo} 页`)}">
  <div class="sb-frame">
    <div class="sb-art">${imgSrc
      ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(displayTitle)}" />`
      : `<div class="sb-missing">插画尚未生成</div>`
    }</div>
    <div class="sb-copy" style="font-size:${typo.fontSizePt}pt;">
      <h2 class="sb-title">${escapeHtml(displayTitle)}</h2>
      ${displaySubTitle ? `<p class="sb-subtitle">${escapeHtml(displaySubTitle)}</p>` : ''}
      <p class="sb-text" data-lang="primary">${escapeHtml(displayBody)}</p>
      ${displayEnBody ? `<p class="sb-text sb-text-en" data-lang="en-US">${escapeHtml(displayEnBody)}</p>` : ''}
      ${audioHtml}
      <div class="sb-folio">${isCover ? '封面' : String(item.page.pageNo).padStart(2, '0')}</div>
    </div>
  </div>
</section>`
  }).join('\n')

  const interactiveControls = mode === 'zip-interactive'
    ? `<header class="sb-reader-bar" aria-label="离线阅读器工具栏">
  <strong>${escapeHtml(bookTitle)}</strong>
  <div class="sb-reader-controls">
    <button type="button" id="sb-prev">上一页</button>
    <span id="sb-counter">1 / ${pages.length}</span>
    <button type="button" id="sb-next">下一页</button>
    <button type="button" id="sb-mode">单页 / 全部</button>
    <select id="sb-lang" aria-label="语言切换"><option value="bilingual">中英双语</option><option value="zh-CN">仅中文</option><option value="en-US">English</option></select>
  </div>
</header>`
    : ''

  const interactiveScript = mode === 'zip-interactive'
    ? `<script>
(() => {
  const pages = Array.from(document.querySelectorAll('.sb-page'));
  const prevBtn = document.getElementById('sb-prev');
  const nextBtn = document.getElementById('sb-next');
  const modeBtn = document.getElementById('sb-mode');
  const langSel = document.getElementById('sb-lang');
  const counter = document.getElementById('sb-counter');
  let index = 0;
  let singleMode = true;
  function stopAllAudio() {
    document.querySelectorAll('audio').forEach((el) => { try { el.pause(); el.currentTime = 0; } catch {} });
  }
  function applyLang() {
    const lang = langSel ? langSel.value : 'bilingual';
    document.querySelectorAll('.sb-text[data-lang="primary"]').forEach((el) => { el.style.display = lang === 'en-US' ? 'none' : ''; });
    document.querySelectorAll('.sb-text-en').forEach((el) => { el.style.display = lang === 'zh-CN' ? 'none' : ''; });
  }
  function render() {
    document.body.dataset.view = singleMode ? 'single' : 'all';
    pages.forEach((p, i) => { p.style.display = !singleMode || i === index ? 'block' : 'none'; });
    if (counter) counter.textContent = (index + 1) + ' / ' + pages.length;
    if (prevBtn) prevBtn.disabled = !singleMode || index <= 0;
    if (nextBtn) nextBtn.disabled = !singleMode || index >= pages.length - 1;
    applyLang();
  }
  prevBtn?.addEventListener('click', () => { if (index > 0) { stopAllAudio(); index--; render(); } });
  nextBtn?.addEventListener('click', () => { if (index < pages.length - 1) { stopAllAudio(); index++; render(); } });
  modeBtn?.addEventListener('click', () => { stopAllAudio(); singleMode = !singleMode; render(); });
  langSel?.addEventListener('change', () => { stopAllAudio(); applyLang(); });
  window.addEventListener('keydown', (e) => {
    if (!singleMode || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName || '')) return;
    if (e.key === 'ArrowLeft' && index > 0) { stopAllAudio(); index--; render(); }
    if (e.key === 'ArrowRight' && index < pages.length - 1) { stopAllAudio(); index++; render(); }
    if (e.key === 'Home') { stopAllAudio(); index = 0; render(); }
    if (e.key === 'End') { stopAllAudio(); index = pages.length - 1; render(); }
  });
  render();
})();
</script>`
    : ''

  return `<!doctype html>
<html lang="${bilingualMode === 'en-US' ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(bookTitle)}</title>
<style>
${fontFaceCss}
@page { size: ${spec.widthMm}mm ${spec.heightMm}mm; margin: 0; }
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: ${mode === 'pdf' || mode === 'page-images' ? '#faf5ec' : '#1e1610'};
  color: #2b2118;
  font-family: 'StorybookSans', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.sb-reader-bar {
  position: sticky; top: 0; z-index: 10;
  display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  padding: 12px 18px; background: #2a1e15; color: #f6ead6; border-bottom: 1px solid #4a3726;
}
.sb-reader-controls { display: flex; align-items: center; gap: 8px; }
.sb-reader-controls button {
  min-height: 40px; padding: 6px 14px; border-radius: 6px; border: 1px solid #8a6a43;
  background: #3b2a1c; color: #f6ead6; cursor: pointer; font-size: 13px;
}
.sb-reader-controls button:disabled { opacity: 0.45; cursor: not-allowed; }
.sb-book {
  display: flex; flex-direction: column; align-items: ${mode === 'page-images' ? 'flex-start' : 'center'};
  gap: ${mode === 'pdf' ? '0' : mode === 'page-images' ? '8px' : '24px'};
  padding: ${mode === 'pdf' || mode === 'page-images' ? '0' : '24px 12px 48px'};
}
.sb-page {
  width: ${spec.widthMm}mm;
  height: ${spec.heightMm}mm;
  max-width: ${mode === 'pdf' || mode === 'page-images' ? 'none' : '100%'};
  background: #faf5ec;
  padding: ${spec.marginMm}mm;
  position: relative;
  overflow: hidden;
  page-break-after: always;
  break-after: page;
  ${mode === 'pdf' || mode === 'page-images' ? '' : 'box-shadow: 0 12px 32px rgba(0,0,0,.35); border-radius: 6px;'}
}
.sb-page:last-child { page-break-after: auto; break-after: auto; }
.sb-frame {
  width: 100%; height: 100%;
  display: flex; flex-direction: column;
  border: 1px solid #e3d5be;
  border-radius: 4mm;
  overflow: hidden;
  background: #fffdf8;
}
.sb-art {
  height: ${imageHeightPct}%;
  width: 100%;
  background: #f2e8d7;
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;
}
.sb-art img { width: 100%; height: 100%; object-fit: cover; display: block; }
.sb-missing { color: #8c7357; font-size: 12pt; padding: 12mm; text-align: center; }
.sb-copy {
  flex: 1;
  padding: 4.5mm 6mm 3.5mm;
  display: flex; flex-direction: column; justify-content: space-between;
  overflow: hidden;
}
.sb-title {
  margin: 0 0 2mm;
  font-family: 'StorybookSerif', 'Songti SC', 'STSong', 'SimSun', serif;
  font-size: 1.25em;
  line-height: 1.3;
  color: #6f4518;
  text-align: center;
}
.sb-subtitle { margin: 0 0 1.5mm; text-align: center; font-size: 0.9em; color: #7a6248; }
.sb-text { margin: 0; line-height: ${spec.lineHeight}; white-space: pre-wrap; color: #2b2118; }
.sb-text-en { margin-top: 2mm; font-size: 0.88em; line-height: 1.5; color: #54412e; }
.sb-folio { text-align: center; font-size: 9pt; color: #9a8064; margin-top: 2mm; }
.sb-audio-bar { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
.sb-audio-item { display: flex; align-items: center; gap: 6px; font-size: 11px; color: #6f4518; }
.sb-audio-item audio { height: 28px; max-width: 220px; }
@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
}
@media print {
  body { background: #faf5ec; }
  .sb-reader-bar, .sb-audio-bar { display: none !important; }
  .sb-book { padding: 0; gap: 0; }
  .sb-page { box-shadow: none; border-radius: 0; }
}
</style>
</head>
<body>
${interactiveControls}
<main class="sb-book">
${pageHtmlList}
</main>
${interactiveScript}
</body>
</html>`
}

export type StorybookOpenTarget = 'file' | 'folder'

export function openLocalExportPath(absolutePath: string, target: StorybookOpenTarget): void {
  if (process.platform === 'win32') {
    const normalized = win32.normalize(absolutePath)
    const args = target === 'folder'
      ? (normalized.includes(',') ? [win32.dirname(normalized)] : [`/select,${normalized}`])
      : [normalized]
    const child = spawn('explorer.exe', args, { detached: true, stdio: 'ignore' })
    child.unref()
    return
  }
  if (process.platform === 'darwin') {
    const args = target === 'folder' ? ['-R', absolutePath] : [absolutePath]
    const child = spawn('open', args, { detached: true, stdio: 'ignore' })
    child.unref()
    return
  }
  const args = target === 'folder' ? [dirname(absolutePath)] : [absolutePath]
  const child = spawn('xdg-open', args, { detached: true, stdio: 'ignore' })
  child.unref()
}

export class StorybookExportService {
  private readonly activeBookExports = new Set<string>()

  constructor(
    private readonly books: StorybookRepository,
    private readonly assets: AssetRepository,
    private readonly exports: ExportService,
    private readonly paths: StoragePaths,
    private readonly pdfEngine: StorybookPdfEngine = new HeadlessChromiumPdfEngine(),
    private readonly openLocalPath: (absolutePath: string, target: StorybookOpenTarget) => void = openLocalExportPath,
  ) {}

  isExporting(bookId: string): boolean {
    return this.activeBookExports.has(bookId)
  }

  listExports(bookId: string): StorybookExportRecord[] {
    return this.books.listExports(bookId)
  }

  readExportFile(exportId: string): { record: StorybookExportRecord; data: Buffer; mimeType: string } {
    const record = this.books.getExportById(exportId)
    if (!record || record.status !== 'success' || !record.relativePath) {
      throw new StorybookError('导出记录不存在或尚未完成', 404, 'storybook_export_not_found')
    }
    const absolute = resolvePrivatePath(this.paths.root, record.relativePath)
    if (!existsSync(absolute)) {
      throw new StorybookError('导出文件已丢失，请重新导出', 404, 'storybook_export_missing')
    }
    const mimeMap: Record<StorybookExportFormat, string> = {
      pdf: 'application/pdf',
      html: 'text/html; charset=utf-8',
      zip: 'application/zip',
      markdown: 'text/markdown; charset=utf-8',
    }
    return { record, data: readFileSync(absolute), mimeType: mimeMap[record.format] }
  }

  openExportFile(exportId: string, target: StorybookOpenTarget): { ok: true; target: StorybookOpenTarget; fileName: string } {
    const record = this.books.getExportById(exportId)
    if (!record || record.status !== 'success' || !record.relativePath) {
      throw new StorybookError('导出记录不存在或尚未完成', 404, 'storybook_export_not_found')
    }
    const absolute = resolvePrivatePath(this.paths.root, record.relativePath)
    if (!existsSync(absolute)) {
      throw new StorybookError('导出文件已丢失，请重新导出', 404, 'storybook_export_missing')
    }
    try {
      this.openLocalPath(absolute, target)
    } catch {
      throw new StorybookError(target === 'folder' ? '无法打开文件所在目录' : '无法打开本地文件', 500, 'storybook_export_open_failed')
    }
    return { ok: true, target, fileName: record.fileName }
  }

  async exportBook(bookId: string, options: StorybookExportOptions): Promise<StorybookExportRecord> {
    const book = this.books.getBook(bookId)
    if (!book) throw new StorybookError('童话书不存在或已删除', 404)
    const orderedPages = this.books.getPages(bookId).sort((a, b) => a.pageNo - b.pageNo)
    if (!orderedPages.length) throw new StorybookError('请先生成故事分镜，再导出童话书', 422)

    const format = options.format
    const variant: StorybookExportVariant = options.variant === 'images' || options.variant === 'rendered-images'
      ? options.variant
      : 'full'
    const layoutId: StorybookLayoutId = options.layout ?? book.settings.pageLayout ?? 'portrait-4x5'
    const bilingualMode = options.bilingual?.mode ?? 'source'

    // Snapshot immutable buffers at export start so concurrent edits/deletes cannot corrupt output.
    this.activeBookExports.add(bookId)
    const exportId = randomUUID()
    const baseName = sanitizeExportFileName(book.title || `${book.settings.protagonistName}的童话书`)
    const ext = format === 'markdown' ? '.md' : `.${format}`
    const zipSuffix = format === 'zip'
      ? (variant === 'images' ? '-images' : variant === 'rendered-images' ? '-pages' : '')
      : ''
    const fileName = `${baseName}${zipSuffix}${ext}`
    let recordCreated = false

    try {
      const missingPages: number[] = []
      const snapshotPages: SnapshotPage[] = []

      for (const page of orderedPages) {
        let imageData: Buffer | null = null
        let imageMime: string | null = null
        let relativeImagePath: string | null = null
        if (page.imageAssetId) {
          const asset = this.assets.getById(page.imageAssetId)
          if (asset && !asset.deletedAt && asset.privateBookId === bookId && asset.privatePurpose === 'illustration') {
            try {
              const abs = this.assets.resolveAbsolutePath(asset)
              if (existsSync(abs)) {
                imageData = readFileSync(abs)
                imageMime = asset.mimeType
                const imgExt = extensionFromMime(asset.mimeType)
                const stem = page.pageNo === 0 ? '000-cover' : String(page.pageNo).padStart(3, '0')
                relativeImagePath = `images/${stem}${imgExt}`
              }
            } catch { /* treated as missing */ }
          }
        }
        if (!imageData) missingPages.push(page.pageNo)
        const tr = options.bilingual?.translations.get(page.id)
        const rawAudio = options.bilingual?.audioByPage?.get(page.id) ?? []
        const audioEntries = rawAudio.map((a) => {
          const stem = page.pageNo === 0 ? '000-cover' : String(page.pageNo).padStart(3, '0')
          const safeLang = a.language === 'en-US' ? 'en-US' : 'zh-CN'
          return {
            language: safeLang,
            relativePath: `audio/${safeLang}/${stem}${extensionFromMime(a.mimeType)}`,
            mimeType: a.mimeType,
            data: a.data,
            durationMs: a.durationMs,
          }
        })
        snapshotPages.push({
          page,
          imageData,
          imageMime,
          relativeImagePath,
          translatedTitle: tr?.title,
          translatedText: tr?.text,
          audioEntries,
        })
      }

      if ((format === 'zip' && (variant === 'full' || variant === 'rendered-images')) && missingPages.length > 0 && !options.allowDraft) {
        throw new StorybookError(
          `仍有 ${missingPages.length} 页缺少插画（页码：${missingPages.join(', ')}）。请先完成插画生成，或勾选「允许导出草稿包」后重试。`,
          422,
          'storybook_export_incomplete',
        )
      }

      if (format === 'zip' && variant === 'images' && snapshotPages.every((p) => !p.imageData)) {
        throw new StorybookError('当前还没有已生成的插画可供导出', 422, 'storybook_export_empty')
      }

      this.books.createExportRecord({
        id: exportId,
        bookId,
        format,
        variant,
        fileName,
        bookRevision: book.revision,
        missingPages,
      })
      recordCreated = true

      mkdirSync(this.paths.exports, { recursive: true })
      const storedFileName = `storybook-${exportId}-${fileName}`
      const relativePath = join('exports', storedFileName).replace(/\\/g, '/')
      const absolutePath = resolvePrivatePath(this.paths.root, relativePath)
      const spec = resolveLayoutSpec(layoutId)
      let outputBytes: Buffer

      if (format === 'markdown') {
        const md = buildStorybookMarkdown(book, snapshotPages, bilingualMode)
        outputBytes = Buffer.from(md, 'utf8')
        writeFileSync(absolutePath, outputBytes)
      } else if (format === 'html') {
        const html = buildStorybookHtml({ book, pages: snapshotPages, layoutId, mode: 'standalone', bilingualMode })
        outputBytes = Buffer.from(html, 'utf8')
        writeFileSync(absolutePath, outputBytes)
      } else if (format === 'pdf') {
        const fonts = loadBundledOflFonts()
        const html = buildStorybookHtml({
          book,
          pages: snapshotPages,
          layoutId,
          mode: 'pdf',
          bilingualMode,
          useLoopbackFonts: fonts.size > 0,
        })
        outputBytes = await this.pdfEngine.renderHtmlToPdf({
          html,
          widthMm: spec.widthMm,
          heightMm: spec.heightMm,
          fontFiles: fonts,
        })
        writeFileSync(absolutePath, outputBytes)
      } else if (variant === 'rendered-images') {
        if (!this.pdfEngine.renderHtmlToPageImages) {
          throw new StorybookError('当前导出引擎不支持逐页渲染带文字图片', 501, 'storybook_page_images_unsupported')
        }
        const fonts = loadBundledOflFonts()
        const pageImagesHtml = buildStorybookHtml({
          book,
          pages: snapshotPages,
          layoutId,
          mode: 'page-images',
          bilingualMode,
          useLoopbackFonts: fonts.size > 0,
        })
        const renderedPngs = await this.pdfEngine.renderHtmlToPageImages({
          html: pageImagesHtml,
          widthMm: spec.widthMm,
          heightMm: spec.heightMm,
          fontFiles: fonts,
        })
        if (renderedPngs.length !== snapshotPages.length) {
          throw new StorybookError(
            `渲染页数与绘本页数不一致（期望 ${snapshotPages.length} 页，实际 ${renderedPngs.length} 页）`,
            502,
            'storybook_page_images_mismatch',
          )
        }
        const entries: Array<{ name: string; data: Uint8Array }> = []
        const pageRecords = snapshotPages.map((item, idx) => {
          const stem = item.page.pageNo === 0 ? '000-cover' : String(item.page.pageNo).padStart(3, '0')
          const renderedImagePath = `pages/${stem}.png`
          entries.push({ name: renderedImagePath, data: renderedPngs[idx] })
          return {
            pageNo: item.page.pageNo,
            pageType: item.page.pageType,
            title: item.page.title,
            renderedImagePath,
            ...(item.translatedTitle ? { translatedTitle: item.translatedTitle } : {}),
          }
        })
        const manifest = {
          schemaVersion: 1,
          title: book.title || `${book.settings.protagonistName}的童话书`,
          protagonistName: book.settings.protagonistName,
          ageBand: book.settings.ageBand,
          theme: book.settings.theme,
          style: book.settings.style,
          layout: spec.id,
          variant,
          bilingualMode,
          draft: missingPages.length > 0,
          missingPages,
          bookRevision: book.revision,
          exportedAt: new Date().toISOString(),
          pages: pageRecords,
        }
        entries.unshift({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') })

        const totalUncompressed = entries.reduce((sum, e) => sum + e.data.byteLength, 0)
        if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
          throw new StorybookError('导出包超过 200MB 安全上限，请先缩减图片或分批导出', 413, 'storybook_export_too_large')
        }

        const exported = this.exports.exportZip(`storybook-${exportId}-${baseName}`, entries)
        const finished = this.books.finishExportRecord(exportId, {
          status: 'success',
          relativePath: exported.relativePath,
          sizeBytes: exported.sizeBytes,
          fileName,
          missingPages,
        })
        return finished!
      } else {
        // ZIP (full or images-only)
        const entries: Array<{ name: string; data: Uint8Array }> = []
        const hasAudio = snapshotPages.some((p) => p.audioEntries.length > 0)
        const manifest = {
          schemaVersion: 1,
          title: book.title || `${book.settings.protagonistName}的童话书`,
          protagonistName: book.settings.protagonistName,
          ageBand: book.settings.ageBand,
          theme: book.settings.theme,
          style: book.settings.style,
          layout: spec.id,
          variant,
          bilingualMode,
          draft: missingPages.length > 0,
          missingPages,
          bookRevision: book.revision,
          exportedAt: new Date().toISOString(),
          pages: snapshotPages.map((item) => ({
            pageNo: item.page.pageNo,
            pageType: item.page.pageType,
            title: item.page.title,
            imagePath: item.relativeImagePath,
            ...(item.translatedTitle ? { translatedTitle: item.translatedTitle } : {}),
            ...(item.audioEntries.length ? { audio: item.audioEntries.map((a) => ({ language: a.language, path: a.relativePath, durationMs: a.durationMs })) } : {}),
          })),
        }
        entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') })

        for (const item of snapshotPages) {
          if (item.imageData && item.relativeImagePath) {
            entries.push({ name: item.relativeImagePath, data: item.imageData })
          }
          if (variant === 'full') {
            for (const audio of item.audioEntries) {
              entries.push({ name: audio.relativePath, data: audio.data })
            }
          }
        }

        if (variant === 'full') {
          const md = buildStorybookMarkdown(book, snapshotPages, bilingualMode)
          entries.push({ name: 'story.md', data: Buffer.from(md, 'utf8') })

          const html = buildStorybookHtml({
            book,
            pages: snapshotPages,
            layoutId,
            mode: hasAudio ? 'zip-interactive' : 'zip-static',
            bilingualMode,
          })
          entries.push({ name: 'index.html', data: Buffer.from(html, 'utf8') })

          const fonts = loadBundledOflFonts()
          const pdfHtml = buildStorybookHtml({
            book,
            pages: snapshotPages,
            layoutId,
            mode: 'pdf',
            bilingualMode,
            useLoopbackFonts: fonts.size > 0,
          })
          const pdfBytes = await this.pdfEngine.renderHtmlToPdf({
            html: pdfHtml,
            widthMm: spec.widthMm,
            heightMm: spec.heightMm,
            fontFiles: fonts,
          })
          entries.push({ name: 'book.pdf', data: pdfBytes })
        }

        const totalUncompressed = entries.reduce((sum, e) => sum + e.data.byteLength, 0)
        if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
          throw new StorybookError('导出包超过 200MB 安全上限，请先缩减图片或分批导出', 413, 'storybook_export_too_large')
        }

        const exported = this.exports.exportZip(`storybook-${exportId}-${baseName}`, entries)
        const finished = this.books.finishExportRecord(exportId, {
          status: 'success',
          relativePath: exported.relativePath,
          sizeBytes: exported.sizeBytes,
          fileName,
          missingPages,
        })
        return finished!
      }

      const finished = this.books.finishExportRecord(exportId, {
        status: 'success',
        relativePath,
        sizeBytes: outputBytes.byteLength,
        fileName,
        missingPages,
      })
      return finished!
    } catch (error) {
      if (recordCreated) {
        const message = error instanceof StorybookError ? error.message : '导出失败，请检查渲染环境后重试'
        this.books.finishExportRecord(exportId, { status: 'failed', errorMessage: message })
      }
      throw error
    } finally {
      this.activeBookExports.delete(bookId)
    }
  }
}
