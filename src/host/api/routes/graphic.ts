import { error, json, type ApiDeps, type RegisterRoute } from './shared'
import { isPrivateAsset } from '../../storage/assetRepository'
import { articleStagePrompts, validateArticleStageInput } from '../../textgen/articleWorkflowService'
import { ARTICLE_ARCHETYPES, ARTICLE_LENGTHS, ARTICLE_WORKFLOW_JSON_LIMIT, inspectArticle, parseArticleWorkflow, ARTICLE_STYLE_PRESET_LIMIT, ARTICLE_STYLE_PRESET_NAME_LIMIT, ARTICLE_STYLES, type ArticleArchetype, type ArticleLength, type ArticleStyle } from '../../../shared/articleWorkflow'
import { articleWithSourceReferences, getArticleParagraphReviews } from '../../../shared/articleEvidence'
import { buildWechatArticleHtml } from '../../publish/WechatPublishService'

function revisionConflict(body: unknown, current: { updatedAt: string } | null): boolean {
  if (!body || typeof body !== 'object' || !Object.hasOwn(body, 'expectedUpdatedAt')) return false
  const expected = (body as { expectedUpdatedAt: unknown }).expectedUpdatedAt
  return expected === null ? current !== null : typeof expected !== 'string' || current?.updatedAt !== expected
}

const conflictMessage = '公众号草稿已在其他标签页更新，请先复制当前修改，再刷新查看最新版本。'

/** Graphic studio session persistence and storyboard ZIP export. */
export function registerGraphicRoutes(deps: ApiDeps, register: RegisterRoute) {
  const { graphicSessions, assets, exports, settings } = deps

  register('/api/paipiange.graphic.article-styles', ['GET', 'POST', 'PUT', 'DELETE'], async (request) => {
    if (request.method === 'GET') return json({ presets: settings.listArticleStylePresets() })

    if (request.method === 'DELETE') {
      const body = await request.json().catch(() => null) as { id?: unknown } | null
      if (!body || typeof body.id !== 'string' || !body.id.trim()) return error('风格预设 ID 无效')
      if (!settings.deleteArticleStylePreset(body.id)) return error('风格预设不存在', 404)
      return json({ presets: settings.listArticleStylePresets() })
    }

    const body = await request.json().catch(() => null) as {
      id?: unknown; name?: unknown; style?: unknown; styleInstruction?: unknown; length?: unknown; archetype?: unknown
    } | null
    if (!body || typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > ARTICLE_STYLE_PRESET_NAME_LIMIT) return error(`名称需为 1 至 ${ARTICLE_STYLE_PRESET_NAME_LIMIT} 个字符`)
    if (body.style !== undefined && (typeof body.style !== 'string' || !Object.hasOwn(ARTICLE_STYLES, body.style))) return error('文章风格无效')
    if (body.styleInstruction !== undefined && (typeof body.styleInstruction !== 'string' || body.styleInstruction.length > 4000)) return error('自定义风格要求最多 4000 字')
    if (body.length !== undefined && (typeof body.length !== 'string' || !Object.hasOwn(ARTICLE_LENGTHS, body.length))) return error('文章篇幅选项无效')
    if (body.archetype !== undefined && (typeof body.archetype !== 'string' || !Object.hasOwn(ARTICLE_ARCHETYPES, body.archetype))) return error('文章类型选项无效')
    if (request.method === 'PUT' && (typeof body.id !== 'string' || !body.id.trim())) return error('更新时必须提供风格预设 ID')
    if (request.method === 'POST' && body.id !== undefined) return error('新建风格预设不能提供 ID')

    const current = typeof body.id === 'string'
      ? settings.listArticleStylePresets().find((preset) => preset.id === body.id)
      : undefined
    if (request.method === 'PUT' && !current) return error('风格预设不存在', 404)
    if (request.method === 'POST' && settings.listArticleStylePresets().length >= ARTICLE_STYLE_PRESET_LIMIT) return error(`最多保存 ${ARTICLE_STYLE_PRESET_LIMIT} 个风格预设`, 409)
    const preset = settings.saveArticleStylePreset({
      ...(typeof body.id === 'string' ? { id: body.id } : {}),
      name: body.name.trim(),
      style: (body.style as ArticleStyle | undefined) ?? current?.style ?? 'clear',
      styleInstruction: (body.styleInstruction as string | undefined) ?? current?.styleInstruction ?? '',
      length: (body.length as ArticleLength | undefined) ?? current?.length ?? 'standard',
      archetype: (body.archetype as ArticleArchetype | undefined) ?? current?.archetype ?? 'explainer',
    })
    if (!preset) return error('风格预设状态已变化，请刷新后重试', 409)
    return json({ preset, presets: settings.listArticleStylePresets() })
  })

  register('/api/paipiange.graphic.article-stage', ['POST'], async (request) => {
    const raw = await request.json().catch(() => null)
    let body
    try { body = validateArticleStageInput(raw) } catch (cause) { return error(cause instanceof Error ? cause.message : '请求体无效') }
    const session = graphicSessions.get()
    if (revisionConflict(raw, session)) return error(conflictMessage, 409)
    if (!session || session.topic.trim() !== body.topic || session.sourceText !== body.sourceText) return error('主题或素材尚未保存，请稍后重试', 409)
    const savedWorkflow = parseArticleWorkflow(session.articleWorkflowJson)
    if (savedWorkflow.stage !== body.stage || savedWorkflow.style !== body.style || savedWorkflow.styleInstruction !== body.styleInstruction || savedWorkflow.length !== body.length || savedWorkflow.archetype !== body.archetype || savedWorkflow.approved.slice(0, body.stage).some((approved) => !approved) || body.previousDrafts.some((draft, index) => draft !== savedWorkflow.drafts[index])) {
      return error('阶段审核状态已变化，请刷新当前草稿后再生成', 409)
    }
    const backend = settings.listBackendsWithSecrets().find((item) => item.id === body.backendId && item.kind === 'llm-text')
    if (!backend?.text?.baseUrl || !backend.text.model) return error('所选文字后端不存在或配置不完整', 404)
    const { generateTextWithPromptDirect } = await import('../../textgen/textGenService')
    try {
      const prompts = articleStagePrompts(body, savedWorkflow.sources)
      const result = await generateTextWithPromptDirect(
        { baseUrl: backend.text.baseUrl, apiKey: backend.text.apiKey ?? '', model: body.model || backend.text.model },
        prompts,
        { signal: request.signal },
      )
      if (!result.text.trim()) return error('模型未返回内容，请重试或更换模型', 502)
      if (result.text.length > 30_000) return error('模型输出超过 30000 字，请调整要求后重试', 502)
      return json({ text: result.text })
    } catch {
      return error('文字模型调用失败，请检查后端连通性、模型配置后重试', 502)
    }
  })

  register('/api/paipiange.graphic.article-style-compare', ['POST'], async (request) => {
    const raw = await request.json().catch(() => null)
    let body
    try { body = validateArticleStageInput(raw) } catch (cause) { return error(cause instanceof Error ? cause.message : '请求体无效') }
    const styles = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { styles?: unknown }).styles : undefined
    if (body.stage !== 7 || !Array.isArray(styles) || styles.length < 2 || styles.length > 3
      || styles.some((style) => typeof style !== 'string' || !Object.hasOwn(ARTICLE_STYLES, style))
      || new Set(styles).size !== styles.length) {
      return error('多风格对照仅支持润色阶段，且需选择 2～3 个不同风格')
    }
    const session = graphicSessions.get()
    if (revisionConflict(raw, session)) return error(conflictMessage, 409)
    if (!session || session.topic.trim() !== body.topic || session.sourceText !== body.sourceText) return error('主题或素材尚未保存，请稍后重试', 409)
    const savedWorkflow = parseArticleWorkflow(session.articleWorkflowJson)
    if (savedWorkflow.stage !== body.stage || savedWorkflow.style !== body.style || savedWorkflow.styleInstruction !== body.styleInstruction
      || savedWorkflow.length !== body.length || savedWorkflow.archetype !== body.archetype
      || savedWorkflow.approved.slice(0, body.stage).some((approved) => !approved)
      || body.previousDrafts.some((draft, index) => draft !== savedWorkflow.drafts[index])) {
      return error('阶段审核状态已变化，请刷新当前草稿后再对比', 409)
    }
    const backend = settings.listBackendsWithSecrets().find((item) => item.id === body.backendId && item.kind === 'llm-text')
    if (!backend?.text?.baseUrl || !backend.text.model) return error('所选文字后端不存在或配置不完整', 404)
    const { generateTextWithPromptDirect } = await import('../../textgen/textGenService')
    const variants = await Promise.all((styles as ArticleStyle[]).map(async (style) => {
      try {
        const prompts = articleStagePrompts({ ...body, style }, savedWorkflow.sources)
        const result = await generateTextWithPromptDirect(
          { baseUrl: backend.text!.baseUrl!, apiKey: backend.text!.apiKey ?? '', model: body.model || backend.text!.model },
          prompts,
          { signal: request.signal },
        )
        const text = result.text.trim()
        if (!text || text.length > 30_000) return { style, text: '', error: '模型输出为空或超过 30000 字上限' }
        return { style, text, error: '' }
      } catch {
        return { style, text: '', error: '该风格生成失败，请检查服务状态后重试' }
      }
    }))
    if (variants.every((variant) => !variant.text)) return error('全部风格生成失败，请检查文字后端后重试', 502)
    return json({ variants })
  })

  register('/api/paipiange.graphic.article-package', ['POST'], async (request) => {
    const raw = await request.json().catch(() => null)
    const session = graphicSessions.get()
    if (revisionConflict(raw, session)) return error(conflictMessage, 409)
    if (!session) return error('当前没有可导出的公众号草稿', 404)
    const workflow = parseArticleWorkflow(session.articleWorkflowJson)
    const content = workflow.drafts[7]?.trim()
    if (!content || !workflow.approved[7] || workflow.stale[7]) return error('请先完成并确认润色稿，再导出资料包', 409)
    const title = session.topic.trim().replace(/[\r\n]+/g, ' ').slice(0, 120) || '公众号文章'
    const sourcedContent = articleWithSourceReferences(content, workflow.sources)
    const markdown = `# ${title}\n\n${sourcedContent}\n`
    const previewHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body style="margin:0">${buildWechatArticleHtml(sourcedContent, 'classic')}</body></html>`
    const paragraphReviews = getArticleParagraphReviews(content, workflow.paragraphReviews, workflow.sources)
    const review = {
      format: 'paipiange-article-package', version: 1, exportedAt: new Date().toISOString(), title,
      profile: { length: workflow.length, archetype: workflow.archetype, style: workflow.style },
      sources: workflow.sources,
      paragraphReviews,
      checks: inspectArticle(content, { length: workflow.length, archetype: workflow.archetype, sources: workflow.sources, paragraphReviews }).checks,
      notice: '规则检查只提供本地提示；来源真实性、事实、版权与合规仍需人工核验。',
    }
    const encoder = new TextEncoder()
    const result = exports.exportZip(title, [
      { name: 'article.md', data: encoder.encode(markdown) },
      { name: 'wechat-preview.html', data: encoder.encode(previewHtml) },
      { name: 'review-and-sources.json', data: encoder.encode(JSON.stringify(review, null, 2)) },
    ])
    const { readFileSync } = await import('node:fs')
    const buffer = readFileSync(exports.resolveAbsolute(result.relativePath))
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
        'Cache-Control': 'no-store',
      },
    })
  })

  register('/api/paipiange.graphic.session', ['GET', 'PUT', 'DELETE'], async (request) => {
      if (request.method === 'GET') {
        return json({ session: graphicSessions.get() })
      }
      if (request.method === 'DELETE') {
        graphicSessions.clear()
        return json({ ok: true })
      }
      const body = await request.json().catch(() => null) as {
        sourceText?: unknown
        topic?: unknown
        pageCount?: unknown
        textPick?: unknown
        imagePick?: unknown
        storyboardJson?: unknown
        pagesJson?: unknown
        sessionId?: unknown
        articleWorkflowJson?: unknown
        expectedUpdatedAt?: unknown
      } | null
      if (!body) return error('请求体无效')
      if (revisionConflict(body, graphicSessions.get())) return error(conflictMessage, 409)
      if (typeof body.articleWorkflowJson === 'string' && body.articleWorkflowJson.length > ARTICLE_WORKFLOW_JSON_LIMIT) return error('长文工作流草稿超过保存上限，请导出后精简再保存', 413)
      if (typeof body.articleWorkflowJson === 'string') {
        try {
          const workflow = JSON.parse(body.articleWorkflowJson) as unknown
          if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) return error('长文工作流草稿格式无效')
        } catch { return error('长文工作流草稿格式无效') }
      }
      graphicSessions.save({
        sourceText: typeof body.sourceText === 'string' ? body.sourceText : '',
        topic: typeof body.topic === 'string' ? body.topic : '',
        pageCount: typeof body.pageCount === 'number' && body.pageCount > 0 ? Math.floor(body.pageCount) : 4,
        textPick: typeof body.textPick === 'string' ? body.textPick : '',
        imagePick: typeof body.imagePick === 'string' ? body.imagePick : '',
        storyboardJson: typeof body.storyboardJson === 'string' ? body.storyboardJson : null,
        pagesJson: typeof body.pagesJson === 'string' ? body.pagesJson : '[]',
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : '',
        articleWorkflowJson: typeof body.articleWorkflowJson === 'string' ? body.articleWorkflowJson : '{}',
      })
      return json({ ok: true, updatedAt: graphicSessions.get()?.updatedAt ?? null })
  })

  register('/api/paipiange.graphic.export', ['POST'], async (request) => {
      const body = await request.json().catch(() => null) as { assetIds?: unknown; title?: string } | null
      if (!body || !Array.isArray(body.assetIds) || !body.assetIds.length) return error('缺少 assetIds')
      const { readFileSync } = await import('node:fs')
      const entries: Array<{ name: string; data: Uint8Array }> = []
      for (let i = 0; i < body.assetIds.length; i++) {
        const asset = assets.getById(String(body.assetIds[i]))
        if (!asset) continue
        if (isPrivateAsset(asset)) return error('童话书私有素材不能通过通用发布接口导出', 403)
        const buffer = readFileSync(assets.resolveAbsolutePath(asset))
        const mime = asset.mimeType?.toLowerCase() ?? ''
        const ext = mime.includes('png') ? '.png' : mime.includes('jpeg') || mime.includes('jpg') ? '.jpg' : mime.includes('webp') ? '.webp' : '.bin'
        entries.push({ name: `page-${String(i + 1).padStart(2, '0')}${ext}`, data: new Uint8Array(buffer) })
      }
      if (!entries.length) return error('没有可导出的已生成图片')
      const result = exports.exportZip(String(body.title ?? '公众号分镜'), entries)
      const absolute = exports.resolveAbsolute(result.relativePath)
      const buffer = readFileSync(absolute)
      return new Response(new Uint8Array(buffer), {
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
          'Cache-Control': 'no-store',
        },
      })
  })
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}
