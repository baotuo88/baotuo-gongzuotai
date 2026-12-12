import { error, json, type ApiDeps, type RegisterRoute } from './shared'
import { isPrivateAsset } from '../../storage/assetRepository'
import { articleStagePrompts, validateArticleStageInput } from '../../textgen/articleWorkflowService'
import { ARTICLE_WORKFLOW_JSON_LIMIT, parseArticleWorkflow } from '../../../shared/articleWorkflow'

/** Graphic studio session persistence and storyboard ZIP export. */
export function registerGraphicRoutes(deps: ApiDeps, register: RegisterRoute) {
  const { graphicSessions, assets, exports, settings } = deps

  register('/api/paipiange.graphic.article-stage', ['POST'], async (request) => {
    const raw = await request.json().catch(() => null)
    let body
    try { body = validateArticleStageInput(raw) } catch (cause) { return error(cause instanceof Error ? cause.message : '请求体无效') }
    const session = graphicSessions.get()
    if (!session || session.topic !== body.topic || session.sourceText !== body.sourceText) return error('主题或素材尚未保存，请稍后重试', 409)
    const savedWorkflow = parseArticleWorkflow(session.articleWorkflowJson)
    if (savedWorkflow.stage !== body.stage || savedWorkflow.style !== body.style || savedWorkflow.styleInstruction !== body.styleInstruction || savedWorkflow.approved.slice(0, body.stage).some((approved) => !approved) || body.previousDrafts.some((draft, index) => draft !== savedWorkflow.drafts[index])) {
      return error('阶段审核状态已变化，请刷新当前草稿后再生成', 409)
    }
    const backend = settings.listBackendsWithSecrets().find((item) => item.id === body.backendId && item.kind === 'llm-text')
    if (!backend?.text?.baseUrl || !backend.text.model) return error('所选文字后端不存在或配置不完整', 404)
    const { generateTextWithPromptDirect } = await import('../../textgen/textGenService')
    try {
      const prompts = articleStagePrompts(body)
      const result = await generateTextWithPromptDirect(
        { baseUrl: backend.text.baseUrl, apiKey: backend.text.apiKey ?? '', model: body.model || backend.text.model },
        prompts,
      )
      if (!result.text.trim()) return error('模型未返回内容，请重试或更换模型', 502)
      if (result.text.length > 30_000) return error('模型输出超过 30000 字，请调整要求后重试', 502)
      return json({ text: result.text })
    } catch {
      return error('文字模型调用失败，请检查后端连通性、模型配置后重试', 502)
    }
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
      } | null
      if (!body) return error('请求体无效')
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
      return json({ ok: true })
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
