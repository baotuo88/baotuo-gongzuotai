import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ComicDialogue, ComicTextPlacement } from '../../shared/comic/types'
import { wrapChineseText } from '../../shared/comic/validation'
import { findPdfBrowser } from '../storybook/StorybookExportService'
import { createBrowserWebSocket } from '../lib/cdp-websocket'

export interface ComposePanelTextInput {
  rawImageBytes: Buffer
  rawMimeType: string
  width: number
  height: number
  caption: string
  dialogues: ComicDialogue[]
  speakerNames?: Record<string, string>
  placement: ComicTextPlacement
}

export interface ComposePanelResult {
  data: Buffer
  mimeType: string
  width: number
  height: number
  renderedText: boolean
  warning?: string
}

/** 构造中文排版 HTML（用于无头浏览器精准渲染，并支持打包内 OFL 思源黑体）。 */
export function buildComicOverlayHtml(input: {
  imageDataUrl: string
  width: number
  height: number
  caption: string
  dialogues: ComicDialogue[]
  speakerNames?: Record<string, string>
  placement: ComicTextPlacement
  hasBundledFont?: boolean
}): { html: string; canvasWidth: number; canvasHeight: number } {
  const { width, height, placement, caption, dialogues, speakerNames = {}, hasBundledFont = false } = input
  const fontFaceCss = hasBundledFont
    ? `@font-face { font-family: 'ComicNotoSC'; src: url('/fonts/NotoSansSC-VF.woff2') format('woff2'); font-weight: 100 900; font-display: block; }`
    : ''
  const fontStack = `${hasBundledFont ? "'ComicNotoSC', " : ''}'Noto Sans SC', 'Microsoft YaHei', 'PingFang SC', 'Heiti SC', sans-serif`

  const cleanCaption = caption.trim()
  const dialogueTexts = dialogues
    .filter((d) => d.text.trim())
    .map((d) => {
      const speaker = d.speakerId && speakerNames[d.speakerId] ? `${speakerNames[d.speakerId]}：` : ''
      return `${speaker}${d.text.trim()}`
    })

  if (placement === 'none' || (!cleanCaption && dialogueTexts.length === 0)) {
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>*{margin:0;padding:0;box-sizing:border-box}html,body{width:${width}px;height:${height}px;overflow:hidden;background:#fff}img{width:100%;height:100%;object-fit:cover;display:block}</style></head><body><img src="${input.imageDataUrl}" alt=""/></body></html>`
    return { html, canvasWidth: width, canvasHeight: height }
  }

  const maxChars = Math.max(12, Math.floor(width / 34))
  const captionLines = cleanCaption ? wrapChineseText(cleanCaption, maxChars, 3) : []
  const dialogueLines = dialogueTexts.flatMap((line) => wrapChineseText(line, Math.max(10, maxChars - 2), 2)).slice(0, 4)

  const fontSize = Math.max(22, Math.min(36, Math.round(width * 0.036)))
  const lineHeight = Math.round(fontSize * 1.48)

  if (placement === 'bottom') {
    // 默认模式：图下独立奶油纸感旁白区，绝不遮挡人物面部。
    const totalLines = captionLines.length + dialogueLines.length
    const barHeight = Math.max(112, Math.round(totalLines * lineHeight + 56))
    const canvasHeight = height + barHeight
    const dialogueHtml = dialogueLines.length
      ? `<div class="dlg">${dialogueLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>`
      : ''
    const captionHtml = captionLines.length
      ? `<div class="cap">${captionLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>`
      : ''

    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      ${fontFaceCss}
      *{margin:0;padding:0;box-sizing:border-box}
      html,body{width:${width}px;height:${canvasHeight}px;overflow:hidden;background:#fdf8f1;font-family:${fontStack}}
      .img-wrap{width:${width}px;height:${height}px;overflow:hidden;background:#f4ece1}
      .img-wrap img{width:100%;height:100%;object-fit:cover;display:block}
      .bar{width:${width}px;height:${barHeight}px;padding:20px 36px;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;gap:8px;background:linear-gradient(180deg,#fffaf2 0%,#f8efe2 100%);border-top:2px solid #e6d5be;color:#3d2618}
      .cap{font-size:${fontSize}px;line-height:1.45;font-weight:700;letter-spacing:0.02em}
      .dlg{font-size:${Math.round(fontSize * 0.88)}px;line-height:1.42;font-weight:600;color:#6c4228}
    </style></head><body>
      <div class="img-wrap"><img src="${input.imageDataUrl}" alt=""/></div>
      <div class="bar">${captionHtml}${dialogueHtml}</div>
    </body></html>`
    return { html, canvasWidth: width, canvasHeight }
  }

  if (placement === 'top') {
    const allLines = [...captionLines, ...dialogueLines].slice(0, 3)
    const barHeight = Math.max(108, Math.round(allLines.length * lineHeight + 48))
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      ${fontFaceCss}
      *{margin:0;padding:0;box-sizing:border-box}
      html,body{width:${width}px;height:${height}px;position:relative;overflow:hidden;font-family:${fontStack}}
      img{width:100%;height:100%;object-fit:cover;display:block}
      .top-bar{position:absolute;top:0;left:0;right:0;min-height:${barHeight}px;padding:20px 32px;background:rgba(255,250,242,0.94);border-bottom:2px solid rgba(185,126,71,0.35);display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;color:#3b2314;font-size:${fontSize}px;line-height:1.45;font-weight:700}
    </style></head><body>
      <img src="${input.imageDataUrl}" alt=""/>
      <div class="top-bar">${allLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>
    </body></html>`
    return { html, canvasWidth: width, canvasHeight: height }
  }

  // bubble：顶部半透明对白气泡 + 底部细条旁白
  const bubblesHtml = dialogueTexts.slice(0, 2).map((line, idx) => {
    const wrapped = wrapChineseText(line, Math.max(8, Math.floor(maxChars * 0.62)), 3)
    const sideClass = idx % 2 === 0 ? 'bubble--left' : 'bubble--right'
    return `<div class="bubble ${sideClass}">${wrapped.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>`
  }).join('')
  const bottomRibbon = captionLines.length
    ? `<div class="ribbon">${captionLines.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}</div>`
    : ''

  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    ${fontFaceCss}
    *{margin:0;padding:0;box-sizing:border-box}
    html,body{width:${width}px;height:${height}px;position:relative;overflow:hidden;font-family:${fontStack}}
    img{width:100%;height:100%;object-fit:cover;display:block}
    .bubbles{position:absolute;top:24px;left:24px;right:24px;display:flex;flex-direction:column;gap:14px}
    .bubble{max-width:74%;padding:14px 22px;border-radius:22px;background:rgba(255,253,248,0.95);border:2.5px solid #4c2f1f;color:#2e1a0f;font-size:${Math.round(fontSize * 0.9)}px;line-height:1.4;font-weight:700;box-shadow:0 6px 18px rgba(32,18,10,0.16)}
    .bubble--left{align-self:flex-start;border-bottom-left-radius:6px}
    .bubble--right{align-self:flex-end;border-bottom-right-radius:6px}
    .ribbon{position:absolute;left:24px;right:24px;bottom:22px;padding:12px 20px;border-radius:14px;background:rgba(41,26,19,0.84);color:#fdf5ea;font-size:${Math.round(fontSize * 0.86)}px;line-height:1.45;font-weight:600;text-align:center}
  </style></head><body>
    <img src="${input.imageDataUrl}" alt=""/>
    ${bubblesHtml ? `<div class="bubbles">${bubblesHtml}</div>` : ''}
    ${bottomRibbon}
  </body></html>`
  return { html, canvasWidth: width, canvasHeight: height }
}

/** 合成多张漫画为 4 格图或竖版长图 HTML。 */
export function buildComicSheetHtml(input: {
  images: Array<{ dataUrl: string; caption?: string }>
  mode: 'long-image' | 'grid-4'
  title?: string
  hasBundledFont?: boolean
}): { html: string; canvasWidth: number; canvasHeight: number } {
  const fontFaceCss = input.hasBundledFont
    ? `@font-face { font-family: 'ComicNotoSC'; src: url('/fonts/NotoSansSC-VF.woff2') format('woff2'); font-weight: 100 900; font-display: block; }`
    : ''
  const fontStack = `${input.hasBundledFont ? "'ComicNotoSC', " : ''}'Noto Sans SC', 'Microsoft YaHei', sans-serif`

  if (input.mode === 'grid-4') {
    const items = input.images.slice(0, 4)
    const canvasWidth = 1200
    const headerH = input.title?.trim() ? 92 : 24
    const cellW = 556
    const cellH = 720
    const rows = Math.ceil(Math.max(1, items.length) / 2)
    const canvasHeight = headerH + rows * cellH + (rows - 1) * 24 + 48
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      ${fontFaceCss}
      *{margin:0;padding:0;box-sizing:border-box}
      html,body{width:${canvasWidth}px;height:${canvasHeight}px;background:#faf2e6;font-family:${fontStack};padding:24px 32px;color:#3d2415}
      h1{font-size:34px;line-height:1.3;margin-bottom:20px;text-align:center;font-weight:800}
      .grid{display:grid;grid-template-columns:repeat(2,${cellW}px);gap:24px}
      .cell{width:${cellW}px;height:${cellH}px;border-radius:16px;overflow:hidden;border:3px solid #624733;background:#fff;display:flex;align-items:center;justify-content:center}
      .cell img{width:100%;height:100%;object-fit:contain;background:#fffaf2}
    </style></head><body>
      ${input.title?.trim() ? `<h1>${escapeHtml(input.title.trim())}</h1>` : ''}
      <div class="grid">${items.map((img) => `<div class="cell"><img src="${img.dataUrl}" alt=""/></div>`).join('')}</div>
    </body></html>`
    return { html, canvasWidth, canvasHeight }
  }

  // long-image
  const canvasWidth = 960
  const headerH = input.title?.trim() ? 96 : 24
  const panelHeightEstimate = 1220
  const canvasHeight = Math.min(16000, headerH + input.images.length * (panelHeightEstimate + 24) + 40)
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
    ${fontFaceCss}
    *{margin:0;padding:0;box-sizing:border-box}
    html,body{width:${canvasWidth}px;min-height:${canvasHeight}px;background:#faf2e6;font-family:${fontStack};padding:24px 28px;color:#3d2415}
    h1{font-size:32px;line-height:1.35;margin-bottom:20px;text-align:center;font-weight:800}
    .strip{display:flex;flex-direction:column;gap:20px}
    .panel{border-radius:16px;overflow:hidden;border:2px solid #d9c3a7;background:#fff}
    .panel img{width:100%;height:auto;display:block}
  </style></head><body>
    ${input.title?.trim() ? `<h1>${escapeHtml(input.title.trim())}</h1>` : ''}
    <div class="strip">${input.images.map((img) => `<div class="panel"><img src="${img.dataUrl}" alt=""/></div>`).join('')}</div>
  </body></html>`
  return { html, canvasWidth, canvasHeight }
}

/**
 * 通用中文排版合成器：独立于生图引擎，不依赖 Python。
 * 优先使用本机无头 Edge/Chrome CDP + OFL 思源黑体精确渲染 PNG；
 * 若当前环境无可用无头浏览器，则保留无字原图并返回清晰提示，不崩溃也不伪造排版成功。
 */
export async function composePanelChineseText(input: ComposePanelTextInput): Promise<ComposePanelResult> {
  if (input.placement === 'none' || (!input.caption.trim() && input.dialogues.every((d) => !d.text.trim()))) {
    return {
      data: input.rawImageBytes,
      mimeType: input.rawMimeType,
      width: input.width,
      height: input.height,
      renderedText: false,
    }
  }

  const browser = findPdfBrowser()
  if (!browser) {
    return {
      data: input.rawImageBytes,
      mimeType: input.rawMimeType,
      width: input.width,
      height: input.height,
      renderedText: false,
      warning: '未检测到本机 Edge/Chrome 渲染器，已保留无字原图（中文对白可在前端预览或安装 Edge/Chrome 后重新排版）',
    }
  }

  const fontBuf = loadNotoSansScFont()
  const imageDataUrl = `data:${input.rawMimeType};base64,${input.rawImageBytes.toString('base64')}`
  const { html, canvasWidth, canvasHeight } = buildComicOverlayHtml({
    imageDataUrl,
    width: input.width,
    height: input.height,
    caption: input.caption,
    dialogues: input.dialogues,
    speakerNames: input.speakerNames,
    placement: input.placement,
    hasBundledFont: Boolean(fontBuf),
  })

  try {
    const png = await renderHtmlToPngViaCdp({
      browserPath: browser.path,
      html,
      width: canvasWidth,
      height: canvasHeight,
      fontBuf,
    })
    return {
      data: png,
      mimeType: 'image/png',
      width: canvasWidth,
      height: canvasHeight,
      renderedText: true,
    }
  } catch (cause) {
    return {
      data: input.rawImageBytes,
      mimeType: input.rawMimeType,
      width: input.width,
      height: input.height,
      renderedText: false,
      warning: `中文排版渲染失败，已保留无字原图：${cause instanceof Error ? cause.message : String(cause)}`,
    }
  }
}

export async function renderComicSheetPng(input: {
  images: Array<{ dataUrl: string; caption?: string }>
  mode: 'long-image' | 'grid-4'
  title?: string
}): Promise<Buffer> {
  const browser = findPdfBrowser()
  if (!browser) {
    throw new Error('未检测到本机 Microsoft Edge 或 Google Chrome，无法在 Host 侧合成拼图')
  }
  const fontBuf = loadNotoSansScFont()
  const { html, canvasWidth, canvasHeight } = buildComicSheetHtml({
    ...input,
    hasBundledFont: Boolean(fontBuf),
  })
  return renderHtmlToPngViaCdp({
    browserPath: browser.path,
    html,
    width: canvasWidth,
    height: canvasHeight,
    fontBuf,
    fullPage: input.mode === 'long-image',
  })
}

function loadNotoSansScFont(): Buffer | null {
  const moduleDir = dirname(fileURLToPath(import.meta.url))
  const dirs = [
    process.env.PAIPIANGE_FONTS_DIR?.trim() || '',
    join(moduleDir, '../videoEngine/packages/shared/fonts'),
    join(moduleDir, 'videoEngine/packages/shared/fonts'),
    join(process.cwd(), 'src/host/videoEngine/packages/shared/fonts'),
    join(process.cwd(), 'lib/videoEngine/packages/shared/fonts'),
  ].filter(Boolean)
  for (const dir of dirs) {
    const file = join(dir, 'NotoSansSC-VF.woff2')
    if (existsSync(file)) {
      try { return readFileSync(file) } catch { /* ignore */ }
    }
  }
  return null
}

async function renderHtmlToPngViaCdp(opts: {
  browserPath: string
  html: string
  width: number
  height: number
  fontBuf: Buffer | null
  fullPage?: boolean
}): Promise<Buffer> {
  let server: Server | null = null
  let proc: ChildProcess | null = null
  const userDataDir = join(tmpdir(), `paipiange-comic-cdp-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
  mkdirSync(userDataDir, { recursive: true })

  try {
    const port = await new Promise<number>((resolve, reject) => {
      server = createServer((req, res) => {
        if (req.url === '/fonts/NotoSansSC-VF.woff2' && opts.fontBuf) {
          res.writeHead(200, { 'Content-Type': 'font/woff2', 'Content-Length': opts.fontBuf.byteLength })
          res.end(opts.fontBuf)
          return
        }
        const buf = Buffer.from(opts.html, 'utf8')
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.byteLength })
        res.end(buf)
      })
      server.on('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const addr = server!.address() as { port: number }
        resolve(addr.port)
      })
    })

    proc = spawn(
      opts.browserPath,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        '--no-sandbox',
        '--disable-gpu',
        '--hide-scrollbars',
        '--disable-dev-shm-usage',
        `--window-size=${opts.width},${Math.min(opts.height, 4096)}`,
        'about:blank',
      ],
      { stdio: 'ignore', windowsHide: true },
    )

    const portFile = join(userDataDir, 'DevToolsActivePort')
    let cdpPort = -1
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (existsSync(portFile)) {
        const lines = readFileSync(portFile, 'utf8').trim().split(/\r?\n/)
        if (lines[0] && Number.isFinite(Number(lines[0]))) {
          cdpPort = Number(lines[0])
          break
        }
      }
      await new Promise((r) => setTimeout(r, 80))
    }
    if (cdpPort < 0) throw new Error('无头浏览器启动超时')

    const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error('未找到无头浏览器页面调试目标')

    const ws = createBrowserWebSocket(pageTarget.webSocketDebuggerUrl)
    let nextId = 1
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
    const send = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<any>((resolve, reject) => {
        const id = nextId++
        pending.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params }))
      })

    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve())
      ws.addEventListener('error', (e) => reject(e))
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as { id?: number; result?: unknown; error?: { message?: string } }
        if (msg.id != null && pending.has(msg.id)) {
          const item = pending.get(msg.id)!
          pending.delete(msg.id)
          if (msg.error) item.reject(new Error(msg.error.message || 'CDP error'))
          else item.resolve(msg.result)
        }
      })
    })

    try {
      await send('Page.enable')
      await send('Emulation.setDeviceMetricsOverride', {
        width: opts.width,
        height: Math.min(opts.height, 16000),
        deviceScaleFactor: 1,
        mobile: false,
      })
      await send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
      // 等待图片与字体全部加载完成
      await send('Runtime.evaluate', {
        awaitPromise: true,
        expression: `new Promise((resolve) => {
          const done = () => Promise.all(Array.from(document.images).map((img) => img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; })))
            .then(() => document.fonts ? document.fonts.ready : Promise.resolve())
            .then(() => setTimeout(resolve, 60));
          if (document.readyState === 'complete') done();
          else window.addEventListener('load', done, { once: true });
        })`,
      })

      let captureHeight = opts.height
      if (opts.fullPage) {
        const metrics = await send('Page.getLayoutMetrics')
        const contentH = Math.ceil(Number(metrics?.cssContentSize?.height || metrics?.contentSize?.height || opts.height))
        captureHeight = Math.min(16000, Math.max(opts.height, contentH))
        await send('Emulation.setDeviceMetricsOverride', {
          width: opts.width,
          height: captureHeight,
          deviceScaleFactor: 1,
          mobile: false,
        })
      }

      const shot = await send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: opts.width, height: captureHeight, scale: 1 },
      })
      return Buffer.from(String(shot.data ?? ''), 'base64')
    } finally {
      try { ws.close() } catch { /* ignore */ }
    }
  } finally {
    if (proc) {
      try { proc.kill('SIGKILL') } catch { /* ignore */ }
    }
    if (server) {
      try { (server as Server).close() } catch { /* ignore */ }
    }
    try { rmSync(userDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
