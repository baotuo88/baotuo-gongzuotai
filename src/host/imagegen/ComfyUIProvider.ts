import { COMFYUI_DEFAULT_MODELS, type ComfyUiConfig, type GeneratedImage, type ImageGenProvider, type ImageGenRequest } from './types'
import { composeSideBySide } from './pngCompose'
import { imageReferenceCapability } from './referenceCapability'
import type { ComfyWorkflowMapping } from '../../shared/comic/types'

export interface MappedWorkflowParams {
  positivePrompt: string
  negativePrompt?: string
  width?: number
  height?: number
  seed?: number
  steps?: number
  cfg?: number
  denoise?: number
  referenceImageDataUrl?: string
  styleImageDataUrl?: string
  characterImageDataUrl?: string
  /** 若服务重启后已有 prompt_id，则优先恢复查询而不再重复提交。 */
  existingPromptId?: string
  onPromptSubmitted?: (promptId: string) => void
}

/** 校验 ComfyUI API 格式工作流（拒绝 UI 导出图格式 `nodes/links`）。 */
export function validateComfyApiWorkflow(workflow: unknown): { ok: true; nodes: Record<string, { class_type: string; inputs: Record<string, unknown> }> } | { ok: false; message: string } {
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) {
    return { ok: false, message: 'ComfyUI 工作流必须是 JSON 对象' }
  }
  const obj = workflow as Record<string, unknown>
  if (Array.isArray(obj.nodes) && Array.isArray(obj.links)) {
    return { ok: false, message: '检测到 ComfyUI 界面版工作流（含 nodes/links）；请在 ComfyUI 中开启 Dev Mode 并导出「API Format」JSON' }
  }
  const entries = Object.entries(obj)
  if (entries.length === 0) {
    return { ok: false, message: 'ComfyUI 工作流为空' }
  }
  const nodes: Record<string, { class_type: string; inputs: Record<string, unknown> }> = {}
  for (const [nodeId, rawNode] of entries) {
    if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
      return { ok: false, message: `节点 ${nodeId} 格式无效` }
    }
    const rec = rawNode as Record<string, unknown>
    if (typeof rec.class_type !== 'string' || !rec.class_type.trim()) {
      return { ok: false, message: `节点 ${nodeId} 缺少 class_type（非 API 格式工作流）` }
    }
    if (!rec.inputs || typeof rec.inputs !== 'object' || Array.isArray(rec.inputs)) {
      return { ok: false, message: `节点 ${nodeId} 缺少 inputs 对象` }
    }
    nodes[nodeId] = {
      class_type: rec.class_type,
      inputs: { ...(rec.inputs as Record<string, unknown>) },
    }
  }
  return { ok: true, nodes }
}

/** 根据节点映射向 API 工作流安全注入参数（深拷贝，不修改原模板）。 */
export function applyComfyWorkflowMapping(
  workflow: Record<string, unknown>,
  mapping: ComfyWorkflowMapping,
  values: {
    positivePrompt: string
    negativePrompt?: string
    width?: number
    height?: number
    seed?: number
    steps?: number
    cfg?: number
    denoise?: number
    referenceImageName?: string
    styleImageName?: string
    characterImageName?: string
  },
): Record<string, unknown> {
  const checked = validateComfyApiWorkflow(workflow)
  if (!checked.ok) throw new Error(checked.message)
  const cloned = JSON.parse(JSON.stringify(checked.nodes)) as Record<string, { class_type: string; inputs: Record<string, unknown> }>

  const setInput = (ref: { nodeId: string; input: string } | undefined, val: unknown, required = false) => {
    if (!ref) return
    if (val === undefined) return
    const node = cloned[ref.nodeId]
    if (!node) {
      if (required) throw new Error(`工作流映射节点不存在：nodeId=${ref.nodeId} (${ref.input})`)
      return
    }
    node.inputs[ref.input] = val
  }

  setInput(mapping.inputs.positivePrompt, values.positivePrompt, true)
  setInput(mapping.inputs.negativePrompt, values.negativePrompt)
  setInput(mapping.inputs.width, values.width)
  setInput(mapping.inputs.height, values.height)
  setInput(mapping.inputs.seed, values.seed)
  setInput(mapping.inputs.steps, values.steps)
  setInput(mapping.inputs.cfg, values.cfg)
  setInput(mapping.inputs.denoise, values.denoise)
  setInput(mapping.inputs.referenceImage, values.referenceImageName)
  setInput(mapping.inputs.styleImage, values.styleImageName)
  setInput(mapping.inputs.characterImage, values.characterImageName)
  return cloned
}

function isValidImageBuffer(buf: Buffer): boolean {
  if (buf.length < 12) return false
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true
  // WebP
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return true
  return false
}

/**
 * Local ComfyUI provider. Builds a minimal txt2img workflow, submits it to
 * `/prompt`, polls `/history/{id}` until completion, then fetches the result
 * image via `/view`.
 *
 * The workflow uses a configurable checkpoint; when the user has not set one,
 * the request fails fast with a clear message rather than guessing.
 */
export class ComfyUIProvider implements ImageGenProvider {
  readonly id = 'comfyui'

  constructor(private readonly config: ComfyUiConfig) {}

  private get base() {
    return this.config.server.replace(/\/+$/, '')
  }

  async generate(request: ImageGenRequest, signal?: AbortSignal): Promise<GeneratedImage[]> {
    const timeoutSignal = this.withTimeout(signal)
    const seed = request.seed ?? Math.floor(Math.random() * 0xffffffff)

    // Reference image(s): Qwen-Image-Edit is a single-image editor. When a single
    // `image` is supplied it is used directly; when two+ `images` are supplied
    // (e.g. the couple-comic female + male anchors), they are stitched side by
    // side into one reference so both characters stay locked in a single pass.
    const rawImages = request.images?.length ? request.images : (request.image ? [request.image] : [])
    if (rawImages.length) {
      const capability = imageReferenceCapability({ kind: 'comfyui', comfyui: this.config })
      if (!capability.supported) throw new Error(capability.reason)
    }
    if (rawImages.length > 2) throw new Error('ComfyUI 当前最多支持两张可拼接的 PNG 参考图，不会忽略多余参考图')
    let referenceDataUrl: string | undefined
    if (rawImages.length === 2) {
      try {
        referenceDataUrl = composeSideBySide(rawImages[0], rawImages[1])
      } catch {
        throw new Error('ComfyUI 无法拼接这些参考图；请使用一张参考图或两张兼容的 PNG')
      }
    } else if (rawImages.length === 1) {
      referenceDataUrl = rawImages[0]
    }
    const uploadedName = referenceDataUrl ? await this.uploadImage(referenceDataUrl, timeoutSignal) : undefined
    const workflow = buildWorkflow(this.config, request, seed, uploadedName)

    const promptId = await this.submit(workflow, timeoutSignal)
    const outputs = await this.poll(promptId, timeoutSignal)
    const images = await this.fetchOutputs(outputs, timeoutSignal)

    if (images.length === 0) throw new Error('ComfyUI 未产出图片')
    return images.map((data) => ({ data, mimeType: 'image/png', meta: { seed, promptId } }))
  }

  /** 使用用户验证/绑定的 ComfyUI API 格式工作流与节点映射执行生成（支持重启后 promptId 恢复）。 */
  async executeMappedWorkflow(
    workflow: Record<string, unknown>,
    mapping: ComfyWorkflowMapping,
    params: MappedWorkflowParams,
    signal?: AbortSignal,
  ): Promise<GeneratedImage[]> {
    const timeoutSignal = this.withTimeout(signal)
    const seed = params.seed ?? Math.floor(Math.random() * 0xffffffff)

    let promptId = params.existingPromptId?.trim() || ''
    if (promptId) {
      // 检查重启前记录的 prompt_id 是否仍在历史中，存在则直接恢复查询。
      const checkRes = await fetch(`${this.base}/history/${promptId}`, { ...(timeoutSignal ? { signal: timeoutSignal } : {}) }).catch(() => null)
      if (!checkRes?.ok) promptId = ''
      else {
        const hist = (await checkRes.json().catch(() => ({}))) as Record<string, unknown>
        if (!hist[promptId]) promptId = ''
      }
    }

    if (!promptId) {
      const referenceImageName = params.referenceImageDataUrl && mapping.inputs.referenceImage
        ? await this.uploadImage(params.referenceImageDataUrl, timeoutSignal)
        : undefined
      const styleImageName = params.styleImageDataUrl && mapping.inputs.styleImage
        ? await this.uploadImage(params.styleImageDataUrl, timeoutSignal)
        : undefined
      const characterImageName = params.characterImageDataUrl && mapping.inputs.characterImage
        ? await this.uploadImage(params.characterImageDataUrl, timeoutSignal)
        : undefined

      const prepared = applyComfyWorkflowMapping(workflow, mapping, {
        positivePrompt: params.positivePrompt,
        negativePrompt: params.negativePrompt,
        width: params.width,
        height: params.height,
        seed,
        steps: params.steps,
        cfg: params.cfg,
        denoise: params.denoise,
        referenceImageName,
        styleImageName,
        characterImageName,
      })

      promptId = await this.submit(prepared, timeoutSignal)
      params.onPromptSubmitted?.(promptId)
    }

    const outputs = await this.poll(promptId, timeoutSignal)
    const images = await this.fetchOutputs(outputs, timeoutSignal, mapping.outputNodeIds)
    if (images.length === 0) throw new Error('ComfyUI 工作流未从指定输出节点产出图片，请检查 outputNodeIds 映射')
    for (const img of images) {
      if (!isValidImageBuffer(img)) throw new Error('ComfyUI 返回的文件不是有效的 PNG/JPEG/WebP 图片')
    }
    return images.map((data) => ({ data, mimeType: 'image/png', meta: { seed, promptId } }))
  }

  /** 检测目标 ComfyUI 服务器是否具备工作流所需的全部节点（不自动安装自定义节点）。 */
  async inspectWorkflowNodes(
    workflow: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; missingNodes: string[]; totalNodes: number; message: string }> {
    const checked = validateComfyApiWorkflow(workflow)
    if (!checked.ok) return { ok: false, missingNodes: [], totalNodes: 0, message: checked.message }
    const requiredTypes = Array.from(new Set(Object.values(checked.nodes).map((n) => n.class_type)))
    const response = await fetch(`${this.base}/object_info`, { signal: signal ?? AbortSignal.timeout(10_000) })
    if (!response.ok) {
      return { ok: false, missingNodes: [], totalNodes: requiredTypes.length, message: `无法查询 ComfyUI 节点目录（HTTP ${response.status}）` }
    }
    const catalog = (await response.json()) as Record<string, unknown>
    const missing = requiredTypes.filter((t) => !(t in catalog))
    if (missing.length > 0) {
      return {
        ok: false,
        missingNodes: missing,
        totalNodes: requiredTypes.length,
        message: `ComfyUI 缺少以下节点：${missing.join('、')}。请在本地 ComfyUI 中手动安装对应插件节点后再启用该工作流（工作台不会自动下载安装第三方节点）。`,
      }
    }
    return {
      ok: true,
      missingNodes: [],
      totalNodes: requiredTypes.length,
      message: `节点核验通过（共 ${requiredTypes.length} 类节点均已就绪）`,
    }
  }

  /** Combine the caller's abort signal with a hard upper bound (10 min, matches the poll deadline). */
  private withTimeout(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(600_000)
    return signal ? AbortSignal.any([signal, timeout]) : timeout
  }

  /** Upload a data-URL reference image to ComfyUI's input directory. */
  private async uploadImage(dataUrl: string, signal?: AbortSignal): Promise<string> {
    const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/)
    if (!match) throw new Error('参考图必须是 base64 编码的 PNG/JPEG/WebP')
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1]
    const bytes = Buffer.from(match[2], 'base64')
    const name = `paipiange-ref-${Date.now()}.${ext}`
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array(bytes)], { type: `image/${ext}` }), name)
    form.append('overwrite', 'true')

    const response = await fetch(`${this.base}/upload/image`, {
      method: 'POST',
      body: form,
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) {
      throw new Error(`ComfyUI /upload/image error ${response.status}`)
    }
    const json = (await response.json()) as { name?: string }
    if (!json.name) throw new Error('ComfyUI /upload/image 未返回文件名')
    return json.name
  }

  private async submit(workflow: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const response = await fetch(`${this.base}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: workflow }),
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) {
      throw new Error(`ComfyUI /prompt error ${response.status}；请检查模型和节点兼容性`)
    }
    const json = (await response.json()) as { prompt_id?: string; error?: unknown }
    if (json.error) throw new Error('ComfyUI rejected workflow；请检查模型和节点兼容性')
    if (!json.prompt_id) throw new Error('ComfyUI /prompt 未返回 prompt_id')
    return json.prompt_id
  }

  private async poll(promptId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const deadline = Date.now() + 600_000
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error('生成已取消')
      const response = await fetch(`${this.base}/history/${promptId}`, { ...(signal ? { signal } : {}) })
      if (!response.ok) throw new Error(`ComfyUI /history error ${response.status}`)
      const history = (await response.json()) as Record<string, unknown>
      const entry = history[promptId] as Record<string, unknown> | undefined
      if (entry) {
        const status = (entry.status ?? {}) as { status_str?: string; completed?: boolean; messages?: Array<[string, Record<string, unknown>]> }
        if (status.completed) return entry
        if (status.status_str === 'error') {
          const execErr = status.messages?.find((m) => Array.isArray(m) && m[0] === 'execution_error')?.[1]
          const errText = `${String(execErr?.exception_type ?? '')} ${String(execErr?.exception_message ?? '')}`
          if (/hostbuf_file_reader_read|out of memory|allocation on device|cuda out of memory/i.test(errText)) {
            throw new Error('ComfyUI 显存或系统虚拟内存不足（模型加载失败），请先释放 ComfyUI 缓存、关闭部分占内存程序或扩大虚拟内存后重试')
          }
          throw new Error('ComfyUI 生成失败；请在本地服务器检查模型和节点兼容性（供应商详情已隐藏）')
        }
      }
      await sleep(2000)
    }
    throw new Error('ComfyUI 生成超时')
  }

  private async fetchOutputs(entry: Record<string, unknown>, signal?: AbortSignal, outputNodeIds?: string[]): Promise<Buffer[]> {
    const outputs = (entry as { outputs?: Record<string, { images?: Array<{ filename: string; type: string; subfolder: string }> }> }).outputs ?? {}
    const allowedIds = outputNodeIds && outputNodeIds.length > 0 ? new Set(outputNodeIds) : null
    const images: Buffer[] = []
    for (const [nodeId, node] of Object.entries(outputs)) {
      if (allowedIds && !allowedIds.has(nodeId)) continue
      for (const image of node.images ?? []) {
        const query = new URLSearchParams({
          filename: image.filename,
          subfolder: image.subfolder ?? '',
          type: image.type ?? 'output',
        })
        const response = await fetch(`${this.base}/view?${query}`, { ...(signal ? { signal } : {}) })
        if (!response.ok) throw new Error(`ComfyUI /view error ${response.status}`)
        images.push(Buffer.from(await response.arrayBuffer()))
      }
    }
    return images
  }
}

function buildWorkflow(
  config: ComfyUiConfig,
  request: ImageGenRequest,
  seed: number,
  referenceImageName?: string,
): Record<string, unknown> {
  const steps = request.steps ?? 20
  const cfg = request.cfg ?? 4.0
  const width = request.width ?? request.size ?? 1024
  const height = request.height ?? request.size ?? 1024
  const positive = request.prompt
  const negative = request.negativePrompt ?? 'blurry, low quality, distorted, deformed, ugly'
  const count = request.count ?? 1
  const denoise = request.denoise ?? 0.7

  // Resolve the split-model files, falling back to the recommended defaults
  // when the user left a field blank (the settings form mirrors these as
  // placeholders, so "blank = use the recommended model").
  const unet = (config.unet?.trim() || COMFYUI_DEFAULT_MODELS.unet)
  const clip = (config.clip?.trim() || COMFYUI_DEFAULT_MODELS.clip)
  const vae = (config.vae?.trim() || COMFYUI_DEFAULT_MODELS.vae)

  // Split-model path (UNet + CLIP + VAE), e.g. Qwen-Image-Edit.
  if (!config.checkpoint?.trim()) {
    // img2img (repaint): encode the uploaded reference into latent space and
    // sample with the requested denoise strength.
    if (referenceImageName) {
      return {
        '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
        '2': { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'qwen_image', device: 'default' } },
        '3': { class_type: 'VAELoader', inputs: { vae_name: vae } },
        '4': { class_type: 'TextEncodeQwenImageEdit', inputs: { clip: ['2', 0], prompt: positive, image: ['5', 0], vae: ['3', 0] } },
        '4n': { class_type: 'TextEncodeQwenImageEdit', inputs: { clip: ['2', 0], prompt: negative, image: ['5', 0], vae: ['3', 0] } },
        '5': { class_type: 'LoadImage', inputs: { image: referenceImageName } },
        '6': { class_type: 'VAEEncode', inputs: { pixels: ['5', 0], vae: ['3', 0] } },
        '7': {
          class_type: 'KSampler',
          inputs: {
            model: ['1', 0],
            positive: ['4', 0],
            negative: ['4n', 0],
            latent_image: ['6', 0],
            seed,
            steps,
            cfg,
            sampler_name: 'euler',
            scheduler: 'simple',
            denoise,
          },
        },
        '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
        '9': { class_type: 'SaveImage', inputs: { images: ['8', 0], filename_prefix: 'paipiange' } },
      }
    }

    return {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
      '2': { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'qwen_image', device: 'default' } },
      '3': { class_type: 'VAELoader', inputs: { vae_name: vae } },
      '4': { class_type: 'TextEncodeQwenImageEdit', inputs: { clip: ['2', 0], prompt: positive } },
      '4n': { class_type: 'TextEncodeQwenImageEdit', inputs: { clip: ['2', 0], prompt: negative } },
      '5': {
        class_type: 'EmptyQwenImageLayeredLatentImage',
        // layers=0 yields a single-image latent; layers>0 produces a multi-frame
        // output (layers+1 images) which is intended for video/editing, not t2i.
        inputs: { width, height, layers: 0, batch_size: count },
      },
      '6': {
        class_type: 'KSampler',
        inputs: {
          model: ['1', 0],
          positive: ['4', 0],
          negative: ['4n', 0],
          latent_image: ['5', 0],
          seed,
          steps,
          cfg,
          sampler_name: 'euler',
          scheduler: 'simple',
          denoise: 1,
        },
      },
      '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
      '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'paipiange' } },
    }
  }

  // Legacy single-checkpoint path (SD1.5/SDXL).
  const checkpoint = config.checkpoint?.trim()
  if (!checkpoint) {
    throw new Error('ComfyUI 未配置模型：请填写 UNet/CLIP/VAE（分离式）或 checkpoint（单文件）')
  }
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: checkpoint } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: positive, clip: ['1', 1] } },
    '3': { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['1', 1] } },
    ...(referenceImageName ? {
      '4image': { class_type: 'LoadImage', inputs: { image: referenceImageName } },
      '4': { class_type: 'VAEEncode', inputs: { pixels: ['4image', 0], vae: ['1', 2] } },
    } : {
      '4': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: count } },
    }),
    '5': {
      class_type: 'KSampler',
      inputs: {
        seed,
        steps,
        cfg,
        sampler_name: 'euler',
        scheduler: 'normal',
        denoise: referenceImageName ? denoise : 1,
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: ['4', 0],
      },
    },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveImage', inputs: { filename_prefix: 'paipiange', images: ['6', 0] } },
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
