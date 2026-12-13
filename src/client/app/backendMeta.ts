import { ChatText, Cpu, ImageSquare, SpeakerHigh } from '@phosphor-icons/react'
import type { Backend, BackendKind, TtsLanguageScope, TtsProtocol } from './hostClient'

export type Toast = (message: string, tone?: 'info' | 'success' | 'warning') => void

export const KIND_META: Record<BackendKind, { label: string; icon: typeof ChatText }> = {
  'llm-text': { label: '文字 API', icon: ChatText },
  'llm-image': { label: '图片 API', icon: ImageSquare },
  comfyui: { label: '本机 ComfyUI', icon: Cpu },
  tts: { label: '语音 TTS', icon: SpeakerHigh },
}

/** ChatGPT2API 号池插件（chatgpt2api-dsh）托管的本地 OpenAI 兼容服务地址。 */
export const POOL_BASE_URL = 'http://127.0.0.1:38650/v1'

/** 判断 baseUrl 是否指向本机 ChatGPT2API 号池（127.0.0.1 / localhost 的 38650 端口）。 */
export function isPoolBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') return false
    return url.port === '38650'
  } catch {
    return false
  }
}

/** 判断一个已保存的后端是否指向本机号池。 */
export function isPoolBackend(backend: Backend): boolean {
  return backend.kind === 'llm-image' && isPoolBaseUrl(backend.llm?.baseUrl ?? '')
}

/** 常用图片 / 文字服务预设。Muse2API 需由用户自行部署并填写其服务地址与凭证。 */
export const CLOUD_PRESETS: Array<{ name: string; kind: BackendKind; baseUrl: string; modelHint: string; protocol?: 'openai' | 'muse2api' }> = [
  { name: 'Muse2API 图片（自托管）', kind: 'llm-image', baseUrl: '', modelHint: '', protocol: 'muse2api' },
  { name: 'Muse2API 对话（自托管）', kind: 'llm-text', baseUrl: '', modelHint: '' },
  { name: 'ChatGPT2API 号池（本机）', kind: 'llm-image', baseUrl: POOL_BASE_URL, modelHint: 'gpt-image-2' },
  { name: '通义万相（阿里云 DashScope）', kind: 'llm-image', baseUrl: 'https://dashscope.aliyuncs.com/api/v1', modelHint: 'wanx2.1-t2i-turbo' },
  { name: '智谱 CogView', kind: 'llm-image', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', modelHint: 'cogview-3-flash' },
  { name: '硅基流动 SiliconFlow', kind: 'llm-image', baseUrl: 'https://api.siliconflow.cn/v1', modelHint: 'black-forest-labs/FLUX.1-schnell' },
  { name: '即梦/豆包（火山方舟）', kind: 'llm-image', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', modelHint: 'doubao-seedream-3-0-t2i' },
]

/** 快捷 TTS 语音引擎预设（本机自定义 HTTP 与 OpenAI 兼容）。 */
export const TTS_PRESETS: Array<{
  name: string
  protocol: TtsProtocol
  baseUrl: string
  model: string
  voices: string
  voicesUrl: string
  bodyTemplate: string
  language: TtsLanguageScope
}> = [
  {
    name: '本机自定义配音服务 (HTTP JSON)',
    protocol: 'custom-http',
    baseUrl: 'http://127.0.0.1:8000/api/generate',
    model: '',
    voices: '',
    voicesUrl: 'http://127.0.0.1:8000/api/voices',
    bodyTemplate: '{"text":"{{text}}","voice_id":"{{voice}}","cfg_value":2.0,"inference_timesteps":10}',
    language: 'zh-CN',
  },
  {
    name: 'OpenAI 兼容语音 API',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: 'tts-1',
    voices: 'alloy, nova, shimmer',
    voicesUrl: '',
    bodyTemplate: '',
    language: 'both',
  },
]

/** Form state for a single backend being created or edited. */
export interface BackendForm {
  name: string
  kind: BackendKind
  // llm-image
  baseUrl: string
  apiKey: string
  model: string
  imageProtocol: 'openai' | 'muse2api'
  // llm-text
  provider: string
  textModel: string
  textBaseUrl: string
  textApiKey: string
  // comfyui
  server: string
  unet: string
  clip: string
  vae: string
  checkpoint: string
  // tts
  ttsProtocol: TtsProtocol
  ttsBaseUrl: string
  ttsApiKey: string
  ttsModel: string
  ttsVoices: string
  ttsVoicesUrl: string
  ttsBodyTemplate: string
  ttsLanguage: TtsLanguageScope
  // extra models stored under this backend (a "group" of models)
  llmModels: string[]
  textModels: string[]
}

export const EMPTY_FORM: BackendForm = {
  name: '',
  kind: 'llm-image',
  baseUrl: '',
  apiKey: '',
  model: '',
  imageProtocol: 'openai',
  provider: '',
  textModel: '',
  textBaseUrl: '',
  textApiKey: '',
  server: 'http://127.0.0.1:8188',
  unet: '',
  clip: '',
  vae: '',
  checkpoint: '',
  ttsProtocol: 'openai',
  ttsBaseUrl: '',
  ttsApiKey: '',
  ttsModel: 'tts-1',
  ttsVoices: 'alloy, nova',
  ttsVoicesUrl: '',
  ttsBodyTemplate: '{"text":"{{text}}","voice_id":"{{voice}}","cfg_value":2.0,"inference_timesteps":10}',
  ttsLanguage: 'zh-CN',
  llmModels: [],
  textModels: [],
}

/** Build a connection-test input from the current (possibly unsaved) form state. */
export function buildTestInput(
  editing: BackendForm,
  backendId?: string | null,
): {
  kind: BackendKind
  backendId?: string
  llm?: { baseUrl: string; apiKey: string; model: string; protocol?: 'openai' | 'muse2api' }
  comfyui?: { server: string }
  text?: { provider?: string; baseUrl?: string; apiKey?: string; model: string }
  tts?: { protocol?: string; baseUrl: string; apiKey?: string; model?: string; voicesUrl?: string }
} | null {
  const idPart = backendId ? { backendId } : {}
  if (editing.kind === 'comfyui') {
    const server = editing.server.trim().replace(/\/+$/, '')
    if (!server) return null
    return { kind: 'comfyui', ...idPart, comfyui: { server } }
  }
  if (editing.kind === 'llm-image') {
    const baseUrl = editing.baseUrl.trim().replace(/\/+$/, '')
    const apiKey = editing.apiKey.trim()
    const model = editing.model.trim()
    if (!baseUrl) return null
    return { kind: 'llm-image', ...idPart, llm: { baseUrl, apiKey, model, protocol: editing.imageProtocol } }
  }
  if (editing.kind === 'llm-text') {
    const provider = editing.provider.trim()
    const model = editing.textModel.trim()
    const baseUrl = editing.textBaseUrl.trim().replace(/\/+$/, '')
    const apiKey = editing.textApiKey.trim()
    if (baseUrl) {
      if (!model) return null
      return { kind: 'llm-text', ...idPart, text: { baseUrl, apiKey, model } }
    }
    if (!provider || !model) return null
    return { kind: 'llm-text', ...idPart, text: { provider, model } }
  }
  if (editing.kind === 'tts') {
    const baseUrl = editing.ttsBaseUrl.trim().replace(/\/+$/, '')
    if (!baseUrl) return null
    return {
      kind: 'tts',
      ...idPart,
      tts: {
        protocol: editing.ttsProtocol,
        baseUrl,
        apiKey: editing.ttsApiKey.trim() || undefined,
        model: editing.ttsModel.trim() || undefined,
        voicesUrl: editing.ttsVoicesUrl.trim() || undefined,
      },
    }
  }
  return null
}

export function summaryOf(backend: Backend): string {
  if (backend.kind === 'llm-image' && backend.llm) return `${backend.llm.model} · ${backend.llm.baseUrl}`
  if (backend.kind === 'llm-text' && backend.text) {
    if (backend.text.baseUrl) return `${backend.text.model} · ${backend.text.baseUrl}`
    return `${backend.text.model} · ${backend.text.provider}`
  }
  if (backend.kind === 'comfyui' && backend.comfyui) {
    const parts = [backend.comfyui.server]
    if (backend.comfyui.unet) parts.push(backend.comfyui.unet)
    else if (backend.comfyui.checkpoint) parts.push(backend.comfyui.checkpoint)
    return parts.join(' · ')
  }
  if (backend.kind === 'tts' && backend.tts) {
    const mode = backend.tts.protocol === 'openai' ? (backend.tts.model || 'OpenAI TTS') : '自定义 HTTP'
    return `${mode} · ${backend.tts.baseUrl}`
  }
  return ''
}

function parseVoicesCsv(raw: string): string[] {
  return Array.from(new Set(raw.split(/[,，\n]+/).map((s) => s.trim()).filter(Boolean)))
}

/** Build the create/update payload from the form state. */
export function buildBackendPayload(editing: BackendForm) {
  const kind = editing.kind
  const parsedVoices = parseVoicesCsv(editing.ttsVoices)
  return {
    name: editing.name.trim(),
    kind,
    ...(kind === 'llm-image'
      ? { llm: { baseUrl: editing.baseUrl.trim().replace(/\/+$/, ''), apiKey: editing.apiKey.trim(), model: editing.model.trim(), protocol: editing.imageProtocol, ...(editing.llmModels.length ? { models: editing.llmModels } : {}) } }
      : {}),
    ...(kind === 'llm-text'
      ? {
          text: {
            provider: editing.provider.trim() || undefined,
            baseUrl: editing.textBaseUrl.trim().replace(/\/+$/, '') || undefined,
            apiKey: editing.textApiKey.trim() || undefined,
            model: editing.textModel.trim(),
            ...(editing.textModels.length ? { models: editing.textModels } : {}),
          },
        }
      : {}),
    ...(kind === 'comfyui'
      ? {
          comfyui: {
            server: editing.server.trim().replace(/\/+$/, ''),
            unet: editing.unet.trim() || undefined,
            clip: editing.clip.trim() || undefined,
            vae: editing.vae.trim() || undefined,
            checkpoint: editing.checkpoint.trim() || undefined,
          },
        }
      : {}),
    ...(kind === 'tts'
      ? {
          tts: {
            protocol: editing.ttsProtocol,
            baseUrl: editing.ttsBaseUrl.trim().replace(/\/+$/, ''),
            apiKey: editing.ttsApiKey.trim() || undefined,
            model: editing.ttsModel.trim() || undefined,
            voices: parsedVoices.length ? parsedVoices : undefined,
            voicesUrl: editing.ttsProtocol === 'custom-http' ? (editing.ttsVoicesUrl.trim() || undefined) : undefined,
            bodyTemplate: editing.ttsProtocol === 'custom-http' ? (editing.ttsBodyTemplate.trim() || undefined) : undefined,
            language: editing.ttsLanguage,
          },
        }
      : {}),
  }
}

/** Convert a saved backend back into editable form state. */
export function toForm(backend: Backend): BackendForm {
  return {
    name: backend.name,
    kind: backend.kind,
    baseUrl: backend.llm?.baseUrl ?? '',
    apiKey: backend.llm?.apiKey ?? '',
    model: backend.llm?.model ?? '',
    imageProtocol: backend.llm?.protocol === 'muse2api' ? 'muse2api' : 'openai',
    provider: backend.text?.provider ?? '',
    textModel: backend.text?.model ?? '',
    textBaseUrl: backend.text?.baseUrl ?? '',
    textApiKey: backend.text?.apiKey ?? '',
    server: backend.comfyui?.server ?? 'http://127.0.0.1:8188',
    unet: backend.comfyui?.unet ?? '',
    clip: backend.comfyui?.clip ?? '',
    vae: backend.comfyui?.vae ?? '',
    checkpoint: backend.comfyui?.checkpoint ?? '',
    ttsProtocol: backend.tts?.protocol ?? 'openai',
    ttsBaseUrl: backend.tts?.baseUrl ?? '',
    ttsApiKey: backend.tts?.apiKey ?? '',
    ttsModel: backend.tts?.model ?? '',
    ttsVoices: (backend.tts?.voices ?? []).join(', '),
    ttsVoicesUrl: backend.tts?.voicesUrl ?? '',
    ttsBodyTemplate: backend.tts?.bodyTemplate ?? '{"text":"{{text}}","voice_id":"{{voice}}","cfg_value":2.0,"inference_timesteps":10}',
    ttsLanguage: backend.tts?.language ?? 'zh-CN',
    llmModels: backend.llm?.models ?? [],
    textModels: backend.text?.models ?? [],
  }
}
