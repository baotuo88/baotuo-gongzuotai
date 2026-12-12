/**
 * Model-list discovery for backend configuration. Lets the settings form offer
 * a "fetch supported models" button so the user can pick a model instead of
 * typing it by hand.
 *
 * Two modes:
 * - Harness mode (text backend with a `provider` and no `baseUrl`): reuse the
 *   host `llm` service's `listModels`.
 * - Direct mode (any backend with a `baseUrl`): call the OpenAI-compatible
 *   `GET {baseUrl}/models` endpoint and return the model ids.
 */

import type { LlmService } from '../textgen/types'

export interface FetchModelsInput {
  kind: 'llm-text' | 'llm-image'
  /** Harness provider route (used only when `baseUrl` is empty). */
  provider?: string
  /** OpenAI-compatible base URL; when set, the `/models` endpoint is queried. */
  baseUrl?: string
  /** API key for direct mode. */
  apiKey?: string
}

export interface FetchModelsResult {
  ok: boolean
  models: string[]
  message?: string
}

/** Query an OpenAI-compatible `/models` endpoint. */
async function fetchOpenAiModels(baseUrl: string, apiKey?: string): Promise<string[]> {
  const base = baseUrl.trim().replace(/\/+$/, '')
  let response: Response
  try {
    response = await fetch(`${base}/models`, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(10000),
    })
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new Error('模型列表请求超时（10 秒）。请确认服务在线，并且运行工作台的服务器可以访问该地址。')
    }
    throw new Error('无法连接模型服务。请检查 Base URL、网络/防火墙设置；Docker 部署时，容器内的 localhost 指向容器自身。')
  }
  if (!response.ok) {
    const guidance = response.status === 401 || response.status === 403
      ? '请检查 API Key、账户权限和该服务要求的鉴权方式。'
      : response.status === 404
        ? '请确认 Base URL 是否包含正确的 API 前缀（常见为 /v1），以及服务是否支持 GET /models。'
        : response.status === 429
          ? '请求频率或账户额度可能已达限制，请稍后重试并检查服务商额度。'
          : response.status >= 500
            ? '模型服务暂时异常，请检查服务商状态或稍后重试。'
            : '请检查服务地址和 OpenAI 兼容接口配置。'
    throw new Error(`模型列表请求失败（HTTP ${response.status}）。${guidance}`)
  }
  const payload: unknown = await response.json().catch(() => null)
  if (typeof payload !== 'object' || payload === null || !Array.isArray((payload as { data?: unknown }).data)) {
    throw new Error('服务返回格式不符合 OpenAI 兼容模型列表；预期响应中包含 data 数组。')
  }
  const data = (payload as { data: unknown[] }).data
  return [...new Set(data.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return []
    const id = (item as { id?: unknown }).id
    return typeof id === 'string' && id.trim() ? [id.trim()] : []
  }))]
}

export default async function fetchBackendModels(
  input: FetchModelsInput,
  llmService?: LlmService,
): Promise<FetchModelsResult> {
  const baseUrl = input.baseUrl?.trim().replace(/\/+$/, '')
  const provider = input.provider?.trim()

  // Direct mode: query the third-party endpoint's /models.
  if (baseUrl) {
    try {
      const models = await fetchOpenAiModels(baseUrl, input.apiKey?.trim() || undefined)
      if (!models.length) return { ok: false, models: [], message: '接口未返回任何模型' }
      return { ok: true, models }
    } catch (cause) {
      return { ok: false, models: [], message: cause instanceof Error ? cause.message : String(cause) }
    }
  }

  // Harness mode: reuse the llm service's listModels.
  if (!provider) {
    return { ok: false, models: [], message: '请先填写 Provider（或第三方 Base URL）' }
  }
  if (!llmService) {
    return { ok: false, models: [], message: 'Harness llm 服务不可用，无法拉取模型列表' }
  }
  if (typeof llmService.listModels !== 'function') {
    return { ok: false, models: [], message: '当前 Provider 不支持列出模型' }
  }
  try {
    const models = (await llmService.listModels(provider)).map((m) => m.id)
    if (!models.length) return { ok: false, models: [], message: `Provider「${provider}」未返回模型列表` }
    return { ok: true, models }
  } catch (cause) {
    return { ok: false, models: [], message: cause instanceof Error ? cause.message : String(cause) }
  }
}
