import { describe, expect, it } from 'vitest'
import { buildBackendPayload, buildTestInput, CLOUD_PRESETS, EMPTY_FORM, isPoolBackend, isPoolBaseUrl, POOL_BASE_URL, summaryOf, toForm, TTS_PRESETS } from './backendMeta'
import type { Backend } from './hostClient'

describe('isPoolBaseUrl', () => {
  it('识别号池默认地址', () => {
    expect(isPoolBaseUrl(POOL_BASE_URL)).toBe(true)
  })

  it('兼容 localhost 与缺少 /v1 路径、尾部斜杠的写法', () => {
    expect(isPoolBaseUrl('http://localhost:38650/v1')).toBe(true)
    expect(isPoolBaseUrl('http://127.0.0.1:38650')).toBe(true)
    expect(isPoolBaseUrl('http://127.0.0.1:38650/v1/')).toBe(true)
    expect(isPoolBaseUrl('https://127.0.0.1:38650/v1')).toBe(true)
  })

  it('拒绝其他端口、远程主机与非 http 协议', () => {
    expect(isPoolBaseUrl('http://127.0.0.1:8188/v1')).toBe(false)
    expect(isPoolBaseUrl('http://api.example.com:38650/v1')).toBe(false)
    expect(isPoolBaseUrl('http://192.168.1.5:38650/v1')).toBe(false)
    expect(isPoolBaseUrl('ftp://127.0.0.1:38650/v1')).toBe(false)
  })

  it('拒绝空串与非法 URL', () => {
    expect(isPoolBaseUrl('')).toBe(false)
    expect(isPoolBaseUrl('not a url')).toBe(false)
  })
})

describe('isPoolBackend', () => {
  const backend = (kind: Backend['kind'], baseUrl?: string): Backend => ({
    id: 'b1',
    name: 'test',
    kind,
    ...(baseUrl ? { llm: { baseUrl, apiKey: 'k', model: 'm' } } : {}),
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  })

  it('llm-image 且地址为号池时命中', () => {
    expect(isPoolBackend(backend('llm-image', POOL_BASE_URL))).toBe(true)
  })

  it('llm-image 但地址非号池、或其他类型时不命中', () => {
    expect(isPoolBackend(backend('llm-image', 'https://dashscope.aliyuncs.com/api/v1'))).toBe(false)
    expect(isPoolBackend(backend('comfyui'))).toBe(false)
    expect(isPoolBackend(backend('llm-text'))).toBe(false)
    expect(isPoolBackend(backend('tts'))).toBe(false)
  })
})

describe('backend metadata & form helpers', () => {
  it('keeps the Muse protocol and saved backend ID when probing a redacted backend', () => {
    const saved: Backend = {
      id: 'image-1', name: 'Muse', kind: 'llm-image', createdAt: '', updatedAt: '',
      llm: { baseUrl: 'https://muse.example/v1', model: 'image', protocol: 'muse2api', hasApiKey: true },
    }
    expect(buildTestInput(toForm(saved), saved.id)).toMatchObject({
      kind: saved.kind, backendId: saved.id, llm: { protocol: 'muse2api', model: 'image', apiKey: '' },
    })
  })

  it('offers separate Muse2API chat and asynchronous image setup presets without inventing host/model values', () => {
    const image = CLOUD_PRESETS.find((preset) => preset.name.includes('Muse2API 图片'))!
    const imageForm = { ...EMPTY_FORM, name: image.name, kind: image.kind, imageProtocol: image.protocol!, model: image.modelHint, baseUrl: image.baseUrl }
    expect(buildBackendPayload(imageForm).llm).toMatchObject({ protocol: 'muse2api', baseUrl: '', model: '' })

    const chat = CLOUD_PRESETS.find((preset) => preset.name.includes('Muse2API 对话'))!
    const chatForm = { ...EMPTY_FORM, name: chat.name, kind: chat.kind, textBaseUrl: 'https://muse.example/v1', textModel: 'muse-spark' }
    expect(buildBackendPayload(chatForm).text).toMatchObject({ baseUrl: 'https://muse.example/v1', model: 'muse-spark' })
  })

  it('builds and round-trips a custom-http TTS backend payload cleanly', () => {
    const preset = TTS_PRESETS[0]
    const form = {
      ...EMPTY_FORM,
      name: preset.name,
      kind: 'tts' as const,
      ttsProtocol: preset.protocol,
      ttsBaseUrl: preset.baseUrl,
      ttsModel: preset.model,
      ttsVoices: 'voice-a, voice-b',
      ttsVoicesUrl: preset.voicesUrl,
      ttsBodyTemplate: preset.bodyTemplate,
      ttsLanguage: preset.language,
    }
    const payload = buildBackendPayload(form)
    expect(payload).toMatchObject({
      kind: 'tts',
      tts: {
        protocol: 'custom-http',
        baseUrl: 'http://127.0.0.1:8000/api/generate',
        voices: ['voice-a', 'voice-b'],
        voicesUrl: 'http://127.0.0.1:8000/api/voices',
        language: 'zh-CN',
      },
    })
    const testInput = buildTestInput(form, 'backend-9')
    expect(testInput).toEqual({
      kind: 'tts',
      backendId: 'backend-9',
      tts: {
        protocol: 'custom-http',
        baseUrl: 'http://127.0.0.1:8000/api/generate',
        apiKey: undefined,
        model: undefined,
        voicesUrl: 'http://127.0.0.1:8000/api/voices',
      },
    })
    const saved: Backend = {
      id: 'backend-9',
      name: payload.name,
      kind: 'tts',
      tts: payload.tts,
      createdAt: '',
      updatedAt: '',
    }
    expect(summaryOf(saved)).toContain('自定义 HTTP')
    expect(toForm(saved).ttsVoices).toBe('voice-a, voice-b')
  })

  it('builds an OpenAI-compatible TTS backend payload without custom-http fields', () => {
    const form = {
      ...EMPTY_FORM,
      name: 'OpenAI TTS',
      kind: 'tts' as const,
      ttsProtocol: 'openai' as const,
      ttsBaseUrl: 'https://api.example.invalid/v1/',
      ttsApiKey: 'sk-test-123',
      ttsModel: 'tts-1',
      ttsVoices: 'alloy, nova',
      ttsVoicesUrl: 'http://ignored.invalid/voices',
      ttsLanguage: 'both' as const,
    }
    const payload = buildBackendPayload(form)
    expect(payload.tts).toEqual({
      protocol: 'openai',
      baseUrl: 'https://api.example.invalid/v1',
      apiKey: 'sk-test-123',
      model: 'tts-1',
      voices: ['alloy', 'nova'],
      voicesUrl: undefined,
      bodyTemplate: undefined,
      language: 'both',
    })
  })
})
