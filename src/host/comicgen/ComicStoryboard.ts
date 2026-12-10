import { readFileSync } from 'node:fs'
import type {
  ComicAspectRatio,
  ComicCharacter,
  ComicPublishPlatform,
  ComicRewriteMode,
  ComicStoryboard,
  ComicStyleDefinition,
  ComicVisionAnalysis,
  SourceBlock,
} from '../../shared/comic/types'
import { validateStoryboard } from '../../shared/comic/validation'
import type { AssetRepository } from '../storage/assetRepository'
import type { SettingsRepository } from '../storage/SettingsRepository'
import { generateTextWithPrompt, generateTextWithPromptDirect } from '../textgen/textGenService'
import { providerRouteOf, type LlmService } from '../textgen/types'
import {
  assertSafeEndpointUrl,
  buildStoryboardSystemPrompt,
  buildStoryboardUserPrompt,
  VISION_ANALYSIS_SYSTEM_PROMPT,
} from './ComicPromptBuilder'
import { extractJsonObject } from './StyleAnalyzer'
import { ComicError } from './types'

export interface StoryboardRunnerDeps {
  settings: SettingsRepository
  assets: AssetRepository
  llm?: LlmService
}

export interface TextBackendResolution {
  mode: 'direct' | 'harness'
  baseUrl?: string
  apiKey?: string
  provider?: string
  model: string
  supportsVision: boolean
}

export function resolveTextBackend(
  deps: { settings: SettingsRepository; llm?: LlmService },
  backendId?: string,
  modelOverride?: string,
): TextBackendResolution | null {
  const backends = deps.settings.listBackendsWithSecrets()
  const chosen = backendId
    ? backends.find((b) => b.id === backendId && b.kind === 'llm-text')
    : undefined

  if (chosen?.text?.baseUrl?.trim()) {
    assertSafeEndpointUrl(chosen.text.baseUrl, '文字/视觉 API 地址')
    const model = modelOverride?.trim() || chosen.text.model?.trim() || ''
    if (!model) return null
    return {
      mode: 'direct',
      baseUrl: chosen.text.baseUrl.trim(),
      apiKey: chosen.text.apiKey ?? '',
      model,
      supportsVision: true,
    }
  }

  if (chosen?.text?.provider?.trim() && deps.llm?.prepareCall) {
    return {
      mode: 'harness',
      provider: chosen.text.provider.trim(),
      model: modelOverride?.trim() || chosen.text.model?.trim() || deps.settings.getTextGenConfig().model,
      supportsVision: false,
    }
  }

  // 自动回退：优先任何已配置的直连文本后端或 Harness 默认路由
  const firstDirect = backends.find((b) => b.kind === 'llm-text' && Boolean(b.text?.baseUrl?.trim()) && Boolean(b.text?.model?.trim()))
  if (!backendId && firstDirect?.text?.baseUrl) {
    assertSafeEndpointUrl(firstDirect.text.baseUrl, '文字/视觉 API 地址')
    return {
      mode: 'direct',
      baseUrl: firstDirect.text.baseUrl.trim(),
      apiKey: firstDirect.text.apiKey ?? '',
      model: modelOverride?.trim() || firstDirect.text.model,
      supportsVision: true,
    }
  }

  if (deps.llm?.prepareCall) {
    const defaults = deps.settings.getTextGenConfig()
    let provider = defaults.provider
    let model = modelOverride?.trim() || defaults.model
    if (typeof deps.llm.listProviders === 'function') {
      const avail = deps.llm.listProviders().map((p) => providerRouteOf(p)).filter(Boolean)
      if (avail.length === 0) return null
      if (!avail.includes(provider)) provider = avail[0]
    }
    if (!provider) return null
    return {
      mode: 'harness',
      provider,
      model,
      supportsVision: false,
    }
  }

  return null
}

export async function runVisionUnderstanding(
  deps: StoryboardRunnerDeps,
  input: {
    sourceBlocks: SourceBlock[]
    visionBackendId?: string
    visionModel?: string
    textBackendId?: string
    textModel?: string
    manualImageNotes?: string
  },
  signal?: AbortSignal,
): Promise<ComicVisionAnalysis | null> {
  const contentImages = input.sourceBlocks
    .filter((b) => b.type === 'image' && (b.purpose ?? 'content') === 'content' && b.assetId)
    .sort((a, b) => a.order - b.order)

  if (contentImages.length === 0) return null

  const backend =
    resolveTextBackend(deps, input.visionBackendId, input.visionModel) ??
    resolveTextBackend(deps, input.textBackendId, input.textModel)

  if (!backend || !backend.supportsVision || backend.mode !== 'direct') {
    if (input.manualImageNotes?.trim()) {
      return {
        theme: input.manualImageNotes.trim().slice(0, 80),
        visibleCharacters: [],
        ocrText: '',
        plotSummary: input.manualImageNotes.trim(),
        uncertainties: ['未调用视觉模型，已采用用户手动填写的图片说明'],
        source: 'manual',
        userEdited: true,
      }
    }
    const hasText = input.sourceBlocks.some((b) => b.type === 'text' && b.text?.trim())
    if (!hasText) {
      throw new ComicError(
        'VISION_UNSUPPORTED',
        '当前未配置支持视觉理解的模型，无法理解纯图片素材；请配置多模态视觉后端，或补充图片文字说明。',
        400,
      )
    }
    return {
      theme: '仅文字理解（图片未参与视觉分析）',
      visibleCharacters: [],
      ocrText: '',
      plotSummary: '',
      uncertainties: ['当前后端不支持视觉输入，未读取图片内容；如需识别图片画面，请在引擎设置中选择支持视觉的模型'],
      source: 'ocr-fallback',
    }
  }

  const dataUrls: string[] = []
  for (const img of contentImages.slice(0, 10)) {
    const asset = deps.assets.getById(img.assetId!)
    if (!asset || asset.deletedAt || asset.privateBookId) continue
    try {
      const buf = readFileSync(deps.assets.resolveAbsolutePath(asset))
      dataUrls.push(`data:${asset.mimeType};base64,${buf.toString('base64')}`)
    } catch {
      // 跳过不可读图片
    }
  }
  if (dataUrls.length === 0) return null

  const textContext = input.sourceBlocks
    .filter((b) => b.type === 'text' && b.text?.trim())
    .map((b) => b.text!.trim())
    .join('\n')

  const userMsg = [
    `共提供 ${dataUrls.length} 张按顺序排列的素材图片。`,
    textContext ? `同时附带的参考文字：\n${textContext.slice(0, 2000)}` : '',
    input.manualImageNotes?.trim() ? `用户补充说明：${input.manualImageNotes.trim()}` : '',
    '请客观描述每张图片可见内容、识别图中文字并列出无法确认的细节，只输出严格 JSON。',
  ].filter(Boolean).join('\n\n')

  const res = await generateTextWithPromptDirect(
    { baseUrl: backend.baseUrl!, apiKey: backend.apiKey ?? '', model: backend.model },
    { system: VISION_ANALYSIS_SYSTEM_PROMPT, user: userMsg, images: dataUrls },
    { signal },
  )

  const parsed = extractJsonObject(res.text)
  if (!parsed) {
    return {
      theme: res.text.trim().slice(0, 80) || '图片素材内容',
      visibleCharacters: [],
      ocrText: '',
      plotSummary: res.text.trim().slice(0, 1500),
      uncertainties: ['视觉模型未返回标准 JSON，已保留其原始文本概括，请按需核对修改'],
      source: 'vision-model',
    }
  }

  return {
    theme: typeof parsed.theme === 'string' ? parsed.theme.trim() : '',
    visibleCharacters: Array.isArray(parsed.visibleCharacters)
      ? parsed.visibleCharacters.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [],
    ocrText: typeof parsed.ocrText === 'string' ? parsed.ocrText.trim() : '',
    plotSummary: typeof parsed.plotSummary === 'string' ? parsed.plotSummary.trim() : '',
    uncertainties: Array.isArray(parsed.uncertainties)
      ? parsed.uncertainties.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [],
    source: 'vision-model',
  }
}

/**
 * 调用文字模型生成并严格校验漫画分镜 JSON（最多 2 轮有限 JSON 修复；绝不伪造假分镜）。
 */
export async function generateValidatedStoryboard(
  deps: StoryboardRunnerDeps,
  input: {
    sourceBlocks: SourceBlock[]
    visionAnalysis?: ComicVisionAnalysis | null
    style: ComicStyleDefinition
    fixedCharacters?: ComicCharacter[]
    pageCount: number
    aspectRatio: ComicAspectRatio
    rewriteMode: ComicRewriteMode
    dialogue: boolean
    generateCopywriting: boolean
    platform: ComicPublishPlatform
    extraRequirement?: string
    manualImageNotes?: string
    textBackendId?: string
    textModel?: string
  },
  signal?: AbortSignal,
): Promise<ComicStoryboard> {
  const backend = resolveTextBackend(deps, input.textBackendId, input.textModel)
  if (!backend) {
    throw new ComicError('CONFIG_MISSING', '未配置可用的文字模型，请先到「设置中心」添加文字后端或配置 Harness 模型', 400)
  }

  const systemPrompt = buildStoryboardSystemPrompt({
    pageCount: input.pageCount,
    rewriteMode: input.rewriteMode,
    dialogue: input.dialogue,
    generateCopywriting: input.generateCopywriting,
    platform: input.platform,
    style: input.style,
    extraRequirement: input.extraRequirement,
  })
  const userPrompt = buildStoryboardUserPrompt({
    sourceBlocks: input.sourceBlocks,
    visionAnalysis: input.visionAnalysis,
    style: input.style,
    fixedCharacters: input.fixedCharacters,
    pageCount: input.pageCount,
    aspectRatio: input.aspectRatio,
    manualImageNotes: input.manualImageNotes,
  })

  const callLlm = async (sys: string, usr: string): Promise<string> => {
    try {
      if (backend.mode === 'direct') {
        const res = await generateTextWithPromptDirect(
          { baseUrl: backend.baseUrl!, apiKey: backend.apiKey ?? '', model: backend.model },
          { system: sys, user: usr },
          { signal },
        )
        return res.text
      }
      const res = await generateTextWithPrompt(
        deps.llm!,
        { provider: backend.provider!, model: backend.model, system: sys, user: usr },
        { signal },
      )
      return res.text
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : String(cause)
      if (/401|403|unauthorized|forbidden/i.test(msg)) {
        throw new ComicError('PROVIDER_AUTH', `文字模型鉴权失败，请检查 API Key：${msg}`, 401, false)
      }
      if (/429|rate.?limit/i.test(msg)) {
        throw new ComicError('RATE_LIMIT', `文字模型触发频率限制，请稍后重试：${msg}`, 429, true)
      }
      if (/timeout|timed out|abort/i.test(msg)) {
        if (signal?.aborted) throw new ComicError('CANCELLED', '用户取消生成', 499, false)
        throw new ComicError('PROVIDER_TIMEOUT', `文字模型响应超时：${msg}`, 504, true)
      }
      throw new ComicError('PLAN_INVALID', `分镜生成失败：${msg}`, 502, true)
    }
  }

  let rawOutput = await callLlm(systemPrompt, userPrompt)
  let lastErrors: string[] = []

  // 最多尝试 1 次原始解析 + 2 次定向 JSON 修复，失败直接交由用户重试，不伪造分镜。
  for (let round = 0; round < 3; round++) {
    const parsed = extractJsonObject(rawOutput)
    if (parsed) {
      const checked = validateStoryboard(parsed, input.pageCount)
      if (checked.ok) {
        // 如果有固定角色参考图，确保 referenceAssetIds 回填到对应角色
        if (input.fixedCharacters?.length) {
          const fixedMap = new Map(input.fixedCharacters.map((c) => [c.id, c]))
          for (const char of checked.storyboard.characters) {
            const preset = fixedMap.get(char.id)
            if (preset?.referenceAssetIds.length) {
              char.referenceAssetIds = [...preset.referenceAssetIds]
            }
          }
        }
        return checked.storyboard
      }
      lastErrors = checked.errors
    } else {
      lastErrors = ['输出不是合法的 JSON 对象']
    }

    if (round === 2 || signal?.aborted) break

    const repairPrompt = [
      `你上一次生成的分镜 JSON 未通过校验，问题如下：\n- ${lastErrors.join('\n- ')}`,
      `请修复上述问题，确保严格输出 ${input.pageCount} 张分镜（index 1..${input.pageCount} 唯一）、所有 characterIds/speakerId 在 characters 中存在，且仅输出纯 JSON。`,
      `上一次输出：\n${rawOutput.slice(0, 6000)}`,
    ].join('\n\n')
    rawOutput = await callLlm(systemPrompt, repairPrompt)
  }

  throw new ComicError(
    'PLAN_INVALID',
    `分镜方案校验未通过（已尝试修复仍失败）：${lastErrors.join('；')}。请点击重试或切换文字模型。`,
    502,
    false,
  )
}
