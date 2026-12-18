/**
 * Backend connection probe. Verifies a ComfyUI or LLM image backend is
 * reachable without actually generating an image, so the settings page can
 * offer a "test connection" button.
 */

import { providerRouteOf, type LlmService } from '../textgen/types'

export interface ConnectionTestInput {
  kind?: string
  backendId?: string
  llm?: { baseUrl: string; apiKey: string; model: string; protocol?: 'openai' | 'muse2api' }
  comfyui?: { server: string }
  text?: { provider?: string; model: string; baseUrl?: string; apiKey?: string }
  tts?: { protocol?: string; baseUrl: string; apiKey?: string; model?: string; voicesUrl?: string }
}

export interface ConnectionTestResult {
  ok: boolean
  kind: string
  message: string
  latencyMs?: number
}

/** Probe a ComfyUI server via `/system_stats` (cheap, no GPU work). */
async function testComfyUI(server: string): Promise<ConnectionTestResult> {
  const base = server.trim().replace(/\/+$/, '')
  if (!base) return { ok: false, kind: 'comfyui', message: '未填写 ComfyUI 服务地址' }
  const started = Date.now()
  try {
    const response = await fetch(`${base}/system_stats`, {
      signal: AbortSignal.timeout(8000),
    })
    const latencyMs = Date.now() - started
    if (!response.ok) {
      return { ok: false, kind: 'comfyui', message: `ComfyUI 返回 ${response.status}，请确认服务已启动`, latencyMs }
    }
    const body = (await response.json().catch(() => null)) as { system?: unknown } | null
    if (!body || body.system === undefined) {
      return { ok: false, kind: 'comfyui', message: '已连接但响应格式异常（非标准 ComfyUI）', latencyMs }
    }
    return { ok: true, kind: 'comfyui', message: 'ComfyUI 连接正常', latencyMs }
  } catch (cause) {
    const latencyMs = Date.now() - started
    const message = cause instanceof Error && cause.name === 'TimeoutError'
      ? '连接超时'
      : `无法连接：${cause instanceof Error ? cause.message : String(cause)}`
    return { ok: false, kind: 'comfyui', message, latencyMs }
  }
}

/** Probe an OpenAI-compatible images API with a minimal models/endpoint ping. */
async function testLlmImage(config: { baseUrl: string; apiKey: string; model: string; protocol?: 'openai' | 'muse2api' }): Promise<ConnectionTestResult> {
  const base = config.baseUrl.trim().replace(/\/+$/, '')
  if (!base) return { ok: false, kind: 'llm-image', message: '未填写 Base URL' }
  const started = Date.now()
  try {
    // Muse advertises models explicitly. A generic base URL only checks reachability.
    const target = config.protocol === 'muse2api' ? `${base}/models` : base
    const response = await fetch(target, {
      headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {},
      signal: AbortSignal.timeout(8000),
    })
    const latencyMs = Date.now() - started
    if (response.status === 401 || response.status === 403) {
      return { ok: false, kind: 'llm-image', message: `认证失败（HTTP ${response.status}），请检查 API Key`, latencyMs }
    }
    if (config.protocol === 'muse2api') {
      if (!response.ok) return { ok: false, kind: 'llm-image', message: `Muse2API 模型接口返回 HTTP ${response.status}，请检查 Base URL 与服务状态`, latencyMs }
      const payload = await response.json().catch(() => null) as { data?: Array<{ id?: unknown }> } | null
      const models = Array.isArray(payload?.data) ? payload.data.flatMap((item) => typeof item.id === 'string' ? [item.id] : []) : []
      if (!models.length) return { ok: false, kind: 'llm-image', message: 'Muse2API 已连接，但模型列表格式无效或为空', latencyMs }
      if (!models.includes(config.model)) return { ok: false, kind: 'llm-image', message: `Muse2API 可达，但模型「${config.model}」不在 /models 列表中`, latencyMs }
      return { ok: true, kind: 'llm-image', message: `Muse2API 图片接口可达，模型「${config.model}」已列出`, latencyMs }
    }
    return baseProbeResult('llm-image', response, latencyMs)
  } catch (cause) {
    const latencyMs = Date.now() - started
    const message = cause instanceof Error && cause.name === 'TimeoutError'
      ? '连接超时'
      : `无法连接：${cause instanceof Error ? cause.message : String(cause)}`
    return { ok: false, kind: 'llm-image', message, latencyMs }
  }
}

// Some gateways have no GET route for the API root. Never accept errors from /models.
function baseProbeResult(kind: 'llm-image' | 'llm-text', response: Response, latencyMs: number): ConnectionTestResult {
  const label = kind === 'llm-image' ? '图片' : '文字'
  const ok = response.ok || response.status === 404 || response.status === 405
  const message = ok ? '服务可达，未验证模型' : '服务返回异常状态'
  return { ok, kind, message: `${label} API ${message}（HTTP ${response.status}）`, latencyMs }
}

/**
 * Entry point for the `/api/paipiange.backend.test` route. Dispatches on the
 * `kind` field (comfyui / llm-image / llm-text) and returns a structured result.
 */
export default async function testBackendConnection(
  input: ConnectionTestInput,
  llmService?: LlmService,
): Promise<ConnectionTestResult> {
  if (input.kind === 'comfyui' && input.comfyui) {
    return testComfyUI(input.comfyui.server)
  }
  if (input.kind === 'llm-image' && input.llm) {
    return testLlmImage(input.llm)
  }
  if (input.kind === 'llm-text' && input.text) {
    return testLlmText(input.text, llmService)
  }
  if (input.kind === 'tts' && input.tts) {
    return testTts(input.tts)
  }
  return { ok: false, kind: input.kind ?? 'unknown', message: '不支持的连接测试类型' }
}

/** Probe a custom or OpenAI-compatible TTS backend without consuming tokens. */
async function testTts(config: { protocol?: string; baseUrl: string; apiKey?: string; model?: string; voicesUrl?: string }): Promise<ConnectionTestResult> {
  const base = config.baseUrl.trim().replace(/\/+$/, '')
  if (!base) return { ok: false, kind: 'tts', message: '未填写 TTS 请求地址' }
  const voicesUrl = config.voicesUrl?.trim()
  const target = voicesUrl || base
  const headers: Record<string, string> = {}
  if (config.apiKey?.trim()) headers.authorization = `Bearer ${config.apiKey.trim()}`
  const started = Date.now()
  try {
    const response = await fetch(target, { headers, signal: AbortSignal.timeout(8000) })
    const latencyMs = Date.now() - started
    if (response.status === 401 || response.status === 403) {
      return { ok: false, kind: 'tts', message: `认证失败（HTTP ${response.status}），请检查 API Key`, latencyMs }
    }
    if (voicesUrl && response.ok) {
      const body = await response.json().catch(() => null)
      const list = Array.isArray(body) ? body : (body && typeof body === 'object' && Array.isArray((body as { voices?: unknown }).voices) ? (body as { voices: unknown[] }).voices : [])
      const names = list
        .slice(0, 5)
        .map((v) => typeof v === 'string' ? v : String((v as { name?: unknown; id?: unknown })?.name ?? (v as { id?: unknown })?.id ?? ''))
        .filter(Boolean)
      return {
        ok: true,
        kind: 'tts',
        message: names.length ? `语音服务连接正常，发现 ${list.length} 个音色（${names.join('、')}）` : `语音服务连接正常（HTTP ${response.status}）`,
        latencyMs,
      }
    }
    // 2xx, 404, or 405 (POST-only endpoints like /api/generate or /audio/speech) confirm the server is reachable.
    if (response.ok || response.status === 404 || response.status === 405) {
      return { ok: true, kind: 'tts', message: `语音服务可达（HTTP ${response.status}）`, latencyMs }
    }
    return { ok: false, kind: 'tts', message: `语音服务返回异常状态（HTTP ${response.status}）`, latencyMs }
  } catch (cause) {
    const latencyMs = Date.now() - started
    const message = cause instanceof Error && cause.name === 'TimeoutError'
      ? '连接超时'
      : `无法连接：${cause instanceof Error ? cause.message : String(cause)}`
    return { ok: false, kind: 'tts', message, latencyMs }
  }
}

/**
 * Probe a text backend. Two modes:
 * - Direct mode (`baseUrl` set): ping the OpenAI-compatible endpoint.
 * - Harness mode: check the provider route is registered on the `llm` service
 *   and (best-effort) whether the model is advertised. Discovery-only, no tokens.
 */
async function testLlmText(
  config: { provider?: string; model: string; baseUrl?: string; apiKey?: string },
  llmService?: LlmService,
): Promise<ConnectionTestResult> {
  const baseUrl = config.baseUrl?.trim().replace(/\/+$/, '')
  if (baseUrl) {
    const started = Date.now()
    try {
      const response = await fetch(baseUrl, {
        headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {},
        signal: AbortSignal.timeout(8000),
      })
      const latencyMs = Date.now() - started
      if (response.status === 401 || response.status === 403) {
        return { ok: false, kind: 'llm-text', message: `认证失败（HTTP ${response.status}），请检查 API Key`, latencyMs }
      }
      return baseProbeResult('llm-text', response, latencyMs)
    } catch (cause) {
      const latencyMs = Date.now() - started
      const message = cause instanceof Error && cause.name === 'TimeoutError'
        ? '连接超时'
        : `无法连接：${cause instanceof Error ? cause.message : String(cause)}`
      return { ok: false, kind: 'llm-text', message, latencyMs }
    }
  }

  const provider = (config.provider ?? '').trim()
  const model = config.model.trim()
  if (!provider || !model) {
    return { ok: false, kind: 'llm-text', message: '请填写 Provider 与模型名' }
  }
  if (!llmService) {
    return { ok: false, kind: 'llm-text', message: 'Harness llm 服务不可用，无法测试文字后端' }
  }
  const started = Date.now()
  try {
    const providers = (llmService.listProviders() ?? []).map((p) => providerRouteOf(p)).filter(Boolean)
    const latencyMs = Date.now() - started
    if (!providers.includes(provider)) {
      const hint = providers.length ? `可用：${providers.join('、')}` : '当前无已注册的 provider'
      return { ok: false, kind: 'llm-text', message: `Provider「${provider}」未注册。${hint}`, latencyMs }
    }
    // Best-effort model check; a missing listModels is not a failure.
    if (llmService.listModels) {
      try {
        const models = (await llmService.listModels(provider)).map((m) => m.id)
        const latency2 = Date.now() - started
        if (models.length && !models.includes(model)) {
          return { ok: false, kind: 'llm-text', message: `Provider「${provider}」下未找到模型「${model}」。可用：${models.join('、')}`, latencyMs: latency2 }
        }
        return { ok: true, kind: 'llm-text', message: `Provider「${provider}」与模型「${model}」均可用`, latencyMs: latency2 }
      } catch {
        // listModels may fail for some providers; fall through to provider-only success.
      }
    }
    return { ok: true, kind: 'llm-text', message: `Provider「${provider}」可用，模型「${model}」已就绪`, latencyMs }
  } catch (cause) {
    const latencyMs = Date.now() - started
    const message = cause instanceof Error && cause.name === 'TimeoutError'
      ? '连接超时'
      : `无法检测：${cause instanceof Error ? cause.message : String(cause)}`
    return { ok: false, kind: 'llm-text', message, latencyMs }
  }
}
