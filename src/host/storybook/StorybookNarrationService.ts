import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  StorybookError,
  type StorybookLanguage,
  type StorybookTtsEngineStatus,
  type StorybookTtsVoice,
} from '../../shared/storybook/types'
import type { Backend, TtsBackendConfig } from '../imagegen/types'
import { SerialGate } from '../queue/SerialGate'
import { EN_VOICES, hasEdgeTtsExecutable, probeDurationSec, synthesizeEdgeTtsBuffer, ZH_VOICES } from '../videogen/ttsService'

export interface StorybookTtsProvider {
  readonly id: string
  readonly label: string
  readonly isLocal: boolean
  getStatus(): Promise<StorybookTtsEngineStatus>
  listVoices(): Promise<StorybookTtsVoice[]>
  synthesize(input: {
    text: string
    language: StorybookLanguage
    voiceId: string
    rate: number
    signal?: AbortSignal
  }): Promise<{ data: Buffer; mimeType: string; durationMs: number }>
}

export function clampTtsRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1.0
  return Math.round(Math.min(1.2, Math.max(0.8, rate)) * 100) / 100
}

export function buildVoiceKey(providerId: string, voiceId: string, rate: number): string {
  const safeProvider = providerId.replace(/[^a-zA-Z0-9_-]/g, '')
  const safeVoice = voiceId.replace(/[^a-zA-Z0-9_ .-]/g, '').trim()
  return `${safeProvider}:${safeVoice}:r${clampTtsRate(rate).toFixed(2)}`
}

export function parseVoiceKey(voiceKey: string): { providerId: string; voiceId: string; rate: number } {
  const match = /^([a-zA-Z0-9_-]+):([^:]{1,120}):r(\d+\.\d{2})$/.exec(voiceKey.trim())
  if (!match) throw new StorybookError('音色指纹 voiceKey 格式无效')
  const rate = Number(match[3])
  if (!Number.isFinite(rate) || rate < 0.8 || rate > 1.2) throw new StorybookError('语速须在 0.8–1.2 之间')
  return { providerId: match[1], voiceId: match[2], rate }
}

/** Parse PCM WAV header to determine exact playback duration in milliseconds. */
export function parseWavDurationMs(data: Buffer): number {
  if (data.length < 44) return 0
  if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') return 0
  let offset = 12
  let byteRate = 0
  let dataBytes = 0
  while (offset + 8 <= data.length) {
    const chunkId = data.toString('ascii', offset, offset + 4)
    const chunkSize = data.readUInt32LE(offset + 4)
    if (chunkId === 'fmt ' && offset + 20 <= data.length) {
      byteRate = data.readUInt32LE(offset + 16)
    } else if (chunkId === 'data') {
      dataBytes = chunkSize
      break
    }
    offset += 8 + chunkSize + (chunkSize % 2)
  }
  if (!byteRate || !dataBytes) return 0
  return Math.max(1, Math.round((dataBytes / byteRate) * 1000))
}

function runPowerShell(script: string, env: Record<string, string>, timeoutMs: number, signal?: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...env } },
    )
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      if (!settled) {
        settled = true
        cleanup()
        try { proc.kill() } catch { /* ignore */ }
        reject(new StorybookError('朗读任务已取消', 499, 'storybook_tts_cancelled'))
      }
    }
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        cleanup()
        try { proc.kill() } catch { /* ignore */ }
        reject(new Error('本地语音合成超时'))
      }
    }, timeoutMs)
    proc.stdout.on('data', (chunk) => { stdout += String(chunk) })
    proc.stderr.on('data', (chunk) => { stderr += String(chunk); if (stderr.length > 2000) stderr = stderr.slice(-2000) })
    proc.on('error', (err) => {
      if (!settled) { settled = true; cleanup(); reject(err) }
    })
    proc.on('close', (code) => {
      if (!settled) { settled = true; cleanup(); resolve({ code: code ?? -1, stdout, stderr }) }
    })
  })
}

/**
 * 100% local offline Windows System.Speech TTS provider.
 * Uses environment-variable Base64 handoff so user/story text is never interpolated into shell commands.
 */
export class WindowsSapiTtsProvider implements StorybookTtsProvider {
  readonly id = 'windows-sapi'
  readonly label = 'Windows 本地语音（完全离线）'
  readonly isLocal = true
  private cachedVoices: StorybookTtsVoice[] | null = null

  async listVoices(): Promise<StorybookTtsVoice[]> {
    if (process.platform !== 'win32') return []
    if (this.cachedVoices) return this.cachedVoices
    const script = [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      '$list = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object {',
      '  $v = $_.VoiceInfo',
      '  [PSCustomObject]@{ id = $v.Name; culture = $v.Culture.Name; gender = [string]$v.Gender }',
      '})',
      '$s.Dispose()',
      '$list | ConvertTo-Json -Compress',
    ].join('; ')
    try {
      const res = await runPowerShell(script, {}, 8000)
      if (res.code !== 0 || !res.stdout.trim()) return []
      const parsed = JSON.parse(res.stdout.trim()) as unknown
      const rawList = Array.isArray(parsed) ? parsed : [parsed]
      const voices: StorybookTtsVoice[] = []
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue
        const { id, culture, gender } = item as { id?: string; culture?: string; gender?: string }
        if (!id || !culture) continue
        const lang: StorybookLanguage | null = /^zh/i.test(culture) ? 'zh-CN' : /^en/i.test(culture) ? 'en-US' : null
        if (!lang) continue
        voices.push({
          id,
          providerId: this.id,
          language: lang,
          label: `${id} (${lang === 'zh-CN' ? '中文·本地' : 'English·Local'}${gender ? ` · ${gender}` : ''})`,
          isLocal: true,
          available: true,
        })
      }
      this.cachedVoices = voices
      return voices
    } catch {
      return []
    }
  }

  async getStatus(): Promise<StorybookTtsEngineStatus> {
    if (process.platform !== 'win32') {
      return {
        id: this.id, label: this.label, isLocal: true, available: false,
        hint: '仅在 Windows 系统可用。', voices: [],
      }
    }
    const voices = await this.listVoices()
    return {
      id: this.id,
      label: this.label,
      isLocal: true,
      available: voices.length > 0,
      hint: voices.length > 0
        ? '本机离线合成，不发送任何文本到第三方网络服务。'
        : '未检测到可用的中文/英文 Windows 系统语音包，请在系统「时间和语言 → 语音」中安装。',
      voices,
    }
  }

  async synthesize(input: {
    text: string
    language: StorybookLanguage
    voiceId: string
    rate: number
    signal?: AbortSignal
  }): Promise<{ data: Buffer; mimeType: string; durationMs: number }> {
    if (process.platform !== 'win32') throw new StorybookError('当前系统不支持 Windows 本地语音', 422)
    const trimmed = input.text.trim()
    if (!trimmed) throw new StorybookError('朗读文本不能为空')
    const voices = await this.listVoices()
    const matched = voices.find((v) => v.id === input.voiceId)
    if (!matched) throw new StorybookError('所选本地音色不存在或未安装', 422)
    if (matched.language !== input.language) {
      throw new StorybookError(`所选音色为 ${matched.language}，不能直接朗读 ${input.language} 内容，请选择匹配语言的音色`, 422)
    }

    const workDir = mkdtempSync(join(tmpdir(), 'paipiange-sapi-'))
    const outPath = join(workDir, 'speech.wav')
    // Map rate 0.8..1.2 -> SAPI rate -3..+3 (clamped integer).
    const sapiRate = Math.max(-4, Math.min(4, Math.round((clampTtsRate(input.rate) - 1.0) * 15)))
    const script = [
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      'try {',
      '  $voice = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:SB_TTS_VOICE_B64))',
      '  $text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:SB_TTS_TEXT_B64))',
      '  $out = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($env:SB_TTS_OUT_B64))',
      '  $s.SelectVoice($voice)',
      '  $s.Rate = [int]$env:SB_TTS_RATE',
      '  $s.SetOutputToWaveFile($out)',
      '  $s.Speak($text)',
      '} finally { $s.Dispose() }',
    ].join('; ')

    try {
      const res = await runPowerShell(
        script,
        {
          SB_TTS_VOICE_B64: Buffer.from(input.voiceId, 'utf8').toString('base64'),
          SB_TTS_TEXT_B64: Buffer.from(trimmed, 'utf8').toString('base64'),
          SB_TTS_OUT_B64: Buffer.from(outPath, 'utf8').toString('base64'),
          SB_TTS_RATE: String(sapiRate),
        },
        45_000,
        input.signal,
      )
      if (res.code !== 0 || !existsSync(outPath)) {
        throw new Error(`Windows 本地语音合成失败：${res.stderr.slice(-240) || `exit ${res.code}`}`)
      }
      const data = readFileSync(outPath)
      const durationMs = parseWavDurationMs(data)
      if (data.byteLength < 64 || durationMs <= 0) {
        throw new Error('Windows 本地语音生成的音频为空或格式异常')
      }
      return { data, mimeType: 'audio/wav', durationMs }
    } finally {
      try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
}

/**
 * Online Microsoft Edge Neural TTS provider (reuses src/host/videogen/ttsService.ts).
 * Explicitly marked non-local; never claims offline privacy.
 */
export class EdgeOnlineTtsProvider implements StorybookTtsProvider {
  readonly id = 'edge-tts'
  readonly label = 'Edge 在线神经语音（需联网）'
  readonly isLocal = false

  async listVoices(): Promise<StorybookTtsVoice[]> {
    const installed = hasEdgeTtsExecutable()
    return [
      ...ZH_VOICES.map((v) => ({
        id: v.id, providerId: this.id, language: 'zh-CN' as const,
        label: `${v.label}（在线）`, isLocal: false, available: installed,
      })),
      ...EN_VOICES.map((v) => ({
        id: v.id, providerId: this.id, language: 'en-US' as const,
        label: `${v.label} (Online)`, isLocal: false, available: installed,
      })),
    ]
  }

  async getStatus(): Promise<StorybookTtsEngineStatus> {
    const voices = await this.listVoices()
    const available = hasEdgeTtsExecutable()
    return {
      id: this.id,
      label: this.label,
      isLocal: false,
      available,
      hint: available
        ? '此引擎为微软在线网络服务，会将故事文本与昵称发送至远程处理（非完全离线）。'
        : '尚未检测到本机 edge-tts 可执行文件；如需使用在线神经音色，可在用户同意后手动安装 Python 包 `pip install edge-tts`。',
      voices,
    }
  }

  async synthesize(input: {
    text: string
    language: StorybookLanguage
    voiceId: string
    rate: number
    signal?: AbortSignal
  }): Promise<{ data: Buffer; mimeType: string; durationMs: number }> {
    const voices = await this.listVoices()
    const matched = voices.find((v) => v.id === input.voiceId)
    if (!matched) throw new StorybookError('不支持的 Edge TTS 音色', 422)
    if (matched.language !== input.language) {
      throw new StorybookError(`所选音色为 ${matched.language}，不能朗读 ${input.language} 内容，请切换对应语言音色`, 422)
    }
    return synthesizeEdgeTtsBuffer({
      text: input.text,
      voice: input.voiceId,
      rate: clampTtsRate(input.rate),
      signal: input.signal,
    })
  }
}

/**
 * Build clean, deterministic narration text from a page's title and body so
 * local neural TTS models never stumble on duplicate punctuation, raw newlines,
 * or repeated headings, keeping speech aligned with displayed text.
 */
export function buildSpokenText(title: string, text: string, language: StorybookLanguage): string {
  const sep = language === 'en-US' ? '. ' : '。'
  const lineBreakSep = language === 'en-US' ? '. ' : '，'
  const cleanLine = (raw: string) => raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((seg) => seg.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .reduce((acc, seg) => {
      if (!acc) return seg
      return /[。！？!?.,;；…]$/.test(acc) ? `${acc}${language === 'en-US' ? ' ' : ''}${seg}` : `${acc}${lineBreakSep}${seg}`
    }, '')

  const cleanTitle = cleanLine(title)
  const cleanBody = cleanLine(text)
  if (!cleanTitle) return cleanBody
  if (!cleanBody) return cleanTitle
  if (cleanBody.startsWith(cleanTitle)) return cleanBody
  const titleHasEnd = /[。！？!?.,;；…]$/.test(cleanTitle)
  return titleHasEnd
    ? `${cleanTitle}${language === 'en-US' ? ' ' : ''}${cleanBody}`
    : `${cleanTitle}${sep}${cleanBody}`
}

/** Only loopback addresses are treated as local offline TTS; all other hosts require remote consent. */
export function isLocalHttpUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

/**
 * Safely render a user-configured JSON template for custom HTTP TTS backends.
 * Parses the template as JSON first and substitutes placeholders inside string
 * leaves so story text with quotes/newlines can never break JSON syntax.
 */
export function renderCustomTtsBody(
  template: string,
  vars: { text: string; voice: string; model: string; rate: number; language: string },
): string {
  const raw = template.trim() || '{"text":"{{text}}","voice_id":"{{voice}}"}'
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new StorybookError('自定义 TTS 请求体模板不是合法 JSON，请检查括号与引号', 422)
  }
  const replace = (node: unknown): unknown => {
    if (typeof node === 'string') {
      if (node === '{{rate}}') return vars.rate
      return node
        .replaceAll('{{text}}', vars.text)
        .replaceAll('{{voice}}', vars.voice)
        .replaceAll('{{model}}', vars.model)
        .replaceAll('{{rate}}', String(vars.rate))
        .replaceAll('{{language}}', vars.language)
    }
    if (Array.isArray(node)) return node.map(replace)
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = replace(v)
      }
      return out
    }
    return node
  }
  return JSON.stringify(replace(parsed))
}

function parseRemoteVoiceList(payload: unknown): Array<{ id: string; label?: string }> {
  const arr = Array.isArray(payload)
    ? payload
    : (payload && typeof payload === 'object' && Array.isArray((payload as { voices?: unknown }).voices)
      ? (payload as { voices: unknown[] }).voices
      : (payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
        ? (payload as { data: unknown[] }).data
        : []))
  const out: Array<{ id: string; label?: string }> = []
  for (const item of arr) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ id: item.trim() })
    } else if (item && typeof item === 'object') {
      const rec = item as { id?: unknown; voice_id?: unknown; name?: unknown; label?: unknown }
      const id = String(rec.id ?? rec.voice_id ?? '').trim()
      const label = String(rec.name ?? rec.label ?? '').trim()
      if (id) out.push({ id, ...(label ? { label } : {}) })
    }
  }
  return out
}

function targetLanguagesForScope(scope: TtsBackendConfig['language']): StorybookLanguage[] {
  if (scope === 'en-US') return ['en-US']
  if (scope === 'both') return ['zh-CN', 'en-US']
  return ['zh-CN']
}

async function detectAudioDurationMs(data: Buffer, mimeType: string): Promise<number> {
  if (mimeType.includes('wav')) {
    const wavMs = parseWavDurationMs(data)
    if (wavMs > 0) return wavMs
  }
  const workDir = mkdtempSync(join(tmpdir(), 'paipiange-tts-probe-'))
  const ext = mimeType.includes('wav') ? '.wav' : mimeType.includes('ogg') ? '.ogg' : '.mp3'
  const filePath = join(workDir, `clip${ext}`)
  try {
    writeFileSync(filePath, data)
    const sec = await probeDurationSec(filePath)
    if (sec > 0) return Math.max(1, Math.round(sec * 1000))
  } catch { /* fallback below */ } finally {
    try { rmSync(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  // Safe non-zero fallback when ffprobe cannot inspect an exotic audio container.
  return Math.max(500, Math.round((data.byteLength / 16000) * 1000))
}

/**
 * User-configured HTTP TTS provider supporting both OpenAI-compatible
 * `/audio/speech` APIs and custom JSON HTTP services (e.g. local VoxCPM2).
 */
export class CustomHttpTtsProvider implements StorybookTtsProvider {
  readonly id: string
  readonly label: string
  readonly isLocal: boolean
  private readonly config: TtsBackendConfig
  private readonly backendName: string

  constructor(backend: Backend) {
    if (backend.kind !== 'tts' || !backend.tts?.baseUrl) {
      throw new StorybookError('无效的自定义 TTS 后端配置', 422)
    }
    this.id = `tts-${backend.id.replace(/[^a-zA-Z0-9_-]/g, '')}`
    this.backendName = backend.name
    this.config = backend.tts
    this.isLocal = isLocalHttpUrl(backend.tts.baseUrl)
    this.label = `${backend.name}（${this.isLocal ? '本机自定义语音' : '远程自定义语音'}）`
  }

  private async fetchVoicesWithReachability(): Promise<{ entries: Array<{ id: string; label?: string }>; reachable: boolean; probeError?: string }> {
    const voicesUrl = this.config.voicesUrl?.trim()
    const staticVoices = (this.config.voices ?? []).map((v) => v.trim()).filter(Boolean)
    if (voicesUrl) {
      try {
        const headers: Record<string, string> = {}
        if (this.config.apiKey?.trim()) headers.authorization = `Bearer ${this.config.apiKey.trim()}`
        const res = await fetch(voicesUrl, { headers, signal: AbortSignal.timeout(3500) })
        if (!res.ok) {
          return {
            entries: staticVoices.map((id) => ({ id })),
            reachable: false,
            probeError: `音色列表接口返回 HTTP ${res.status}`,
          }
        }
        const json = await res.json().catch(() => null)
        const remote = parseRemoteVoiceList(json)
        if (remote.length > 0) return { entries: remote, reachable: true }
        if (staticVoices.length > 0) return { entries: staticVoices.map((id) => ({ id })), reachable: true }
      } catch (cause) {
        return {
          entries: staticVoices.map((id) => ({ id })),
          reachable: false,
          probeError: cause instanceof Error && cause.name === 'TimeoutError' ? '连接超时' : '无法连接到语音服务',
        }
      }
    }
    const fallback = staticVoices.length
      ? staticVoices
      : (this.config.protocol === 'openai' ? ['alloy'] : ['default'])
    return { entries: fallback.map((id) => ({ id })), reachable: true }
  }

  private mapVoices(entries: Array<{ id: string; label?: string }>, reachable: boolean): StorybookTtsVoice[] {
    const langs = targetLanguagesForScope(this.config.language)
    const out: StorybookTtsVoice[] = []
    for (const entry of entries) {
      const safeId = entry.id.replace(/:/g, '').trim()
      if (!safeId) continue
      for (const lang of langs) {
        const displayName = entry.label && entry.label !== safeId ? `${entry.label} (${safeId})` : safeId
        out.push({
          id: safeId,
          providerId: this.id,
          language: lang,
          label: `${this.backendName} · ${displayName}${this.isLocal ? '（本机）' : '（远程）'}`,
          isLocal: this.isLocal,
          available: reachable,
        })
      }
    }
    return out
  }

  async listVoices(): Promise<StorybookTtsVoice[]> {
    const { entries, reachable } = await this.fetchVoicesWithReachability()
    return this.mapVoices(entries, reachable)
  }

  async getStatus(): Promise<StorybookTtsEngineStatus> {
    const { entries, reachable, probeError } = await this.fetchVoicesWithReachability()
    const voices = this.mapVoices(entries, reachable)
    const modeLabel = this.config.protocol === 'openai'
      ? `OpenAI 兼容 · ${this.config.model || '未填模型'}`
      : '自定义 HTTP JSON'
    return {
      id: this.id,
      label: this.label,
      isLocal: this.isLocal,
      available: reachable && voices.length > 0,
      hint: reachable
        ? `${modeLabel}（${entries.length} 个音色）· ${this.isLocal ? '本机服务，故事文本不离开本机。' : '远程服务，合成前需确认外传授权。'}`
        : `${probeError || '服务未启动'}（${this.config.voicesUrl || this.config.baseUrl}），请先启动该语音服务后点击刷新。`,
      voices,
    }
  }

  async synthesize(input: {
    text: string
    language: StorybookLanguage
    voiceId: string
    rate: number
    signal?: AbortSignal
  }): Promise<{ data: Buffer; mimeType: string; durationMs: number }> {
    const trimmed = input.text.trim()
    if (!trimmed) throw new StorybookError('朗读文本不能为空')
    const allowedLangs = targetLanguagesForScope(this.config.language)
    if (!allowedLangs.includes(input.language)) {
      throw new StorybookError(`该 TTS 后端配置为 ${allowedLangs.join('/')}，不支持 ${input.language}`, 422)
    }

    const base = this.config.baseUrl.trim()
    const url = this.config.protocol === 'openai'
      ? (/\/audio\/speech\/?$/i.test(base) ? base.replace(/\/+$/, '') : `${base.replace(/\/+$/, '')}/audio/speech`)
      : base
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.config.apiKey?.trim()) headers.authorization = `Bearer ${this.config.apiKey.trim()}`

    const rate = clampTtsRate(input.rate)
    const body = this.config.protocol === 'openai'
      ? JSON.stringify({
        model: this.config.model?.trim() || 'tts-1',
        input: trimmed,
        voice: input.voiceId,
        speed: rate,
        response_format: 'mp3',
      })
      : renderCustomTtsBody(
        this.config.bodyTemplate || '{"text":"{{text}}","voice_id":"{{voice}}"}',
        { text: trimmed, voice: input.voiceId, model: this.config.model?.trim() || '', rate, language: input.language },
      )

    const signal = input.signal
      ? AbortSignal.any([input.signal, AbortSignal.timeout(120_000)])
      : AbortSignal.timeout(120_000)

    let response: Response
    try {
      response = await fetch(url, { method: 'POST', headers, body, signal })
    } catch (cause) {
      if (input.signal?.aborted) throw new StorybookError('朗读任务已取消', 499, 'storybook_tts_cancelled')
      const msg = cause instanceof Error && cause.name === 'TimeoutError'
        ? `TTS 服务响应超时（${this.backendName}）`
        : `无法连接 TTS 服务（${this.backendName}），请确认服务已启动且地址正确`
      throw new StorybookError(msg, 502, 'storybook_tts_unreachable')
    }

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new StorybookError(`TTS 认证失败（HTTP ${response.status}），请检查 API Key`, 401, 'storybook_tts_auth')
      }
      throw new StorybookError(`TTS 服务返回 HTTP ${response.status}，请检查地址、模型、音色或 JSON 模板`, 502, 'storybook_tts_upstream')
    }

    const ct = (response.headers.get('content-type') || '').toLowerCase()
    if (ct.includes('application/json') || ct.includes('text/')) {
      const errJson = (await response.json().catch(() => null)) as { error?: unknown; message?: unknown } | null
      const reason = typeof errJson?.error === 'string'
        ? errJson.error
        : typeof errJson?.message === 'string'
          ? errJson.message
          : '服务返回了非音频响应'
      throw new StorybookError(`TTS 合成失败：${reason.slice(0, 120)}`, 502, 'storybook_tts_invalid_response')
    }

    const data = Buffer.from(await response.arrayBuffer())
    if (data.byteLength < 64) throw new StorybookError('TTS 服务返回了空音频', 502, 'storybook_tts_empty')
    const isWav = ct.includes('wav') || (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WAVE')
    const mimeType = isWav ? 'audio/wav' : ct.includes('ogg') ? 'audio/ogg' : 'audio/mpeg'
    const durationMs = await detectAudioDurationMs(data, mimeType)
    if (trimmed.length >= 12 && durationMs < 250) {
      throw new StorybookError(`TTS 返回音频过短（${durationMs}ms），疑似被截断或生成异常，请重试`, 502, 'storybook_tts_truncated')
    }
    return { data, mimeType, durationMs }
  }
}

export class StorybookNarrationEngine {
  private readonly staticProviders: StorybookTtsProvider[]
  private readonly getDynamicProviders?: () => StorybookTtsProvider[]
  private readonly localGate = new SerialGate()

  constructor(providers?: StorybookTtsProvider[], getDynamicProviders?: () => StorybookTtsProvider[]) {
    this.staticProviders = providers ?? [new WindowsSapiTtsProvider(), new EdgeOnlineTtsProvider()]
    this.getDynamicProviders = getDynamicProviders
  }

  private allProviders(): StorybookTtsProvider[] {
    const dynamic = this.getDynamicProviders ? this.getDynamicProviders() : []
    // Put user-configured custom TTS backends first so they are immediately visible in the selector.
    return [...dynamic, ...this.staticProviders]
  }

  async listEngines(): Promise<StorybookTtsEngineStatus[]> {
    const results: StorybookTtsEngineStatus[] = []
    for (const provider of this.allProviders()) {
      results.push(await provider.getStatus())
    }
    return results
  }

  getProvider(providerId: string): StorybookTtsProvider {
    const provider = this.allProviders().find((p) => p.id === providerId)
    if (!provider) throw new StorybookError(`不支持的语音引擎：${providerId}`, 422)
    return provider
  }

  async synthesizeByVoiceKey(input: {
    text: string
    language: StorybookLanguage
    voiceKey: string
    signal?: AbortSignal
  }): Promise<{ data: Buffer; mimeType: string; durationMs: number; isLocal: boolean }> {
    const { providerId, voiceId, rate } = parseVoiceKey(input.voiceKey)
    const provider = this.getProvider(providerId)
    const runSynth = () => provider.synthesize({
      text: input.text,
      language: input.language,
      voiceId,
      rate,
      signal: input.signal,
    })
    // Local TTS engines (Windows SAPI & local GPU/CPU HTTP services like VoxCPM2)
    // run strictly 1-at-a-time so ordinary PCs stay responsive and inference never races.
    const res = provider.isLocal
      ? await this.localGate.run(runSynth, input.signal)
      : await runSynth()
    return { ...res, isLocal: provider.isLocal }
  }
}
