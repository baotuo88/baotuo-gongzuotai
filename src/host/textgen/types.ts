
/** Minimal text-generation service surface used by the standalone server adapter. */

export type StreamChunk =
  | { type: 'block-start'; index: number; blockType: string }
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'reasoning-delta'; index: number; text: string }
  | { type: 'block-end'; index: number; block: unknown }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'finish'; reason: string; replayState?: unknown }

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

/** One registered provider route, as returned by `listProviders()`. */
export interface LlmProviderInfo {
  /** dsh 的 `listProviders()` 返回 provider 元数据，标识字段是 `id`（不是 `provider`）。 */
  id?: string
  /** 兼容旧字段：部分 host 实现可能仍暴露 `provider`。 */
  provider?: string
  [key: string]: unknown
}

/** 从一条 provider 元数据里稳健地取出路由名（优先 `id`，回退 `provider`）。 */
export function providerRouteOf(info: LlmProviderInfo | undefined): string {
  if (!info) return ''
  return (typeof info.id === 'string' && info.id) || (typeof info.provider === 'string' && info.provider) || ''
}

/** One advertised model for a provider, as returned by `listModels()`. */
export interface LlmModelInfo {
  id: string
  [key: string]: unknown
}

export interface GenerateOptions {
  /** Registered provider route (e.g. `huatu717333`), selects the adapter. */
  provider: string
  /** Provider-specific model id (e.g. `deepseek-flash`). */
  model: string
  /** Optional system prompt text. */
  system?: string
  /** Messages in the exact order the provider sees them. */
  messages: Array<{ role: string; content: string }>
  /** Optional max output tokens. */
  maxTokens?: number
  /** Optional sampling temperature. */
  temperature?: number
  /** Optional stop sequences. */
  stop?: string[]
  /** Optional abort signal. */
  signal?: AbortSignal
}

export interface PreparedCall {
  stream: () => AsyncIterable<StreamChunk>
}

export interface LlmService {
  /** Resolve a single call (async) into an executable, cancellable call. */
  prepareCall: (config: GenerateOptions, signal?: AbortSignal, configure?: unknown) => Promise<PreparedCall>
  /** List currently registered provider routes. */
  listProviders: () => LlmProviderInfo[]
  /** List models advertised by a registered provider (async). */
  listModels?: (provider: string) => Promise<LlmModelInfo[]>
}

export type LlmContext = { llm?: LlmService }

/** Throw when the configured text-generation service is unavailable. */
export class LlmUnavailableError extends Error {
  constructor() {
    super('paipiange: 文本模型服务不可用，无法生成文本')
    this.name = 'LlmUnavailableError'
  }
}

export function resolveLlm(ctx: LlmContext): LlmService {
  const service = ctx.llm
  if (!service || typeof service.prepareCall !== 'function') {
    throw new LlmUnavailableError()
  }
  return service
}
