import { COMFYUI_DEFAULT_MODELS, type Backend } from './types'

/** Implementation compatibility only, never a claim of successful server/model validation. */
export function imageReferenceCapability(backend: Pick<Backend, 'kind' | 'llm' | 'comfyui'> | null | undefined): { supported: boolean; reason: string } {
  if (backend?.kind === 'llm-image' && backend.llm?.baseUrl && backend.llm.model) {
    return { supported: true, reason: '已实现 OpenAI 兼容 /images/edits；所选供应商与模型仍需真实参考图任务验证' }
  }
  if (backend?.kind === 'comfyui' && backend.comfyui?.server) {
    const config = backend.comfyui
    if (config.checkpoint?.trim()) return { supported: true, reason: '已实现 SD1.5/SDXL checkpoint 的 LoadImage/VAEEncode 图生图；模型架构与节点仍需实机验证' }
    const unet = config.unet?.trim() || COMFYUI_DEFAULT_MODELS.unet
    const clip = config.clip?.trim() || COMFYUI_DEFAULT_MODELS.clip
    const vae = config.vae?.trim() || COMFYUI_DEFAULT_MODELS.vae
    if (/qwen[_-]image[_-]edit/i.test(unet) && /qwen[_-]2[._]5[_-]vl/i.test(clip) && /qwen[_-]image[_-]vae/i.test(vae)) {
      return { supported: true, reason: '已实现 Qwen Image Edit 图像条件节点；所选模型和服务器节点仍需实机验证' }
    }
    return { supported: false, reason: '当前分离式模型没有已实现的参考图工作流；请配置 Qwen Image Edit 或 SD1.5/SDXL checkpoint' }
  }
  return { supported: false, reason: '请选择已配置的参考图生图后端；文本模型不支持图像编辑' }
}
