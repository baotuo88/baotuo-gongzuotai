import type { Backend } from '../host/imagegen/types'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmService, PreparedCall, StreamChunk } from '../host/textgen/types'

type BackendSource = () => Backend[]

/** OpenAI-compatible text provider backed by credentials stored in Host settings. */
export class OpenAiLlmService implements LlmService {
  constructor(private readonly getBackends: BackendSource) {}

  listProviders(): LlmProviderInfo[] {
    return this.textBackends().map((backend) => ({ id: backend.id, provider: backend.id, name: backend.name }))
  }

  async listModels(provider: string): Promise<LlmModelInfo[]> {
    const backend = this.findBackend(provider)
    if (!backend?.text) return []
    const models = [...new Set([backend.text.model, ...(backend.text.models ?? [])].filter(Boolean))]
    return models.map((id) => ({ id }))
  }

  async prepareCall(config: GenerateOptions, signal?: AbortSignal): Promise<PreparedCall> {
    const backend = this.findBackend(config.provider)
    if (!backend?.text?.baseUrl || !backend.text.apiKey) {
      throw new Error('请先在设置中心配置一个带 API 地址和密钥的文本模型后端')
    }

    return {
      stream: () => this.streamCompletion(backend.text!, config, signal ?? config.signal),
    }
  }

  private textBackends(): Backend[] {
    return this.getBackends().filter((backend) =>
      backend.kind === 'llm-text' && Boolean(backend.text?.baseUrl && backend.text.apiKey),
    )
  }

  private findBackend(provider: string): Backend | undefined {
    const backends = this.textBackends()
    return backends.find((backend) => backend.id === provider || backend.text?.provider === provider)
      ?? (backends.length === 1 ? backends[0] : undefined)
  }

  private async *streamCompletion(
    config: NonNullable<Backend['text']>,
    request: GenerateOptions,
    signal?: AbortSignal,
  ): AsyncIterable<StreamChunk> {
    const baseUrl = config.baseUrl!.trim().replace(/\/+$/, '')
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model: request.model || config.model,
        messages: [
          ...(request.system ? [{ role: 'system', content: request.system }] : []),
          ...request.messages,
        ],
        max_tokens: request.maxTokens,
        temperature: request.temperature,
        stop: request.stop,
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal,
    })

    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => '')
      throw new Error(`模型服务请求失败（HTTP ${response.status}）${detail ? `：${detail.slice(0, 500)}` : ''}`)
    }

    yield { type: 'block-start', index: 0, blockType: 'text' }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let finishReason = 'stop'
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          const data = frame.split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim())
            .join('\n')
          if (data && data !== '[DONE]') {
            let event: Record<string, unknown>
            try { event = JSON.parse(data) as Record<string, unknown> } catch { event = {} }
            const choices = Array.isArray(event.choices) ? event.choices as Array<Record<string, unknown>> : []
            const choice = choices[0]
            const delta = choice?.delta as Record<string, unknown> | undefined
            if (typeof delta?.content === 'string' && delta.content) {
              yield { type: 'text-delta', index: 0, text: delta.content }
            }
            if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason
            const usage = event.usage as Record<string, unknown> | undefined
            if (usage) {
              yield {
                type: 'usage',
                usage: {
                  inputTokens: Number(usage.prompt_tokens) || 0,
                  outputTokens: Number(usage.completion_tokens) || 0,
                },
              }
            }
          }
          boundary = buffer.indexOf('\n\n')
        }
      }
    } finally {
      reader.releaseLock()
    }
    yield { type: 'block-end', index: 0, block: { type: 'text' } }
    yield { type: 'finish', reason: finishReason }
  }
}
