import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  StorybookError, type StorybookDisplayLanguage, type StorybookExportFormat,
  type StorybookExportVariant, type StorybookLanguage, type StorybookLayoutId,
  type StorybookSort, type StorybookViewMode,
} from '../../../shared/storybook/types'
import { json, type ApiDeps, type RegisterRoute } from './shared'

const THEME_COVER_IDS = new Set([
  'magical-forest',
  'star-adventure',
  'dinosaur-world',
  'princess-castle',
  'ocean-adventure',
  'kindergarten-diary',
])
const themeCoverCache = new Map<string, Buffer>()

function loadThemeCover(themeId: string): Buffer | null {
  if (!THEME_COVER_IDS.has(themeId)) return null
  const cached = themeCoverCache.get(themeId)
  if (cached) return cached
  const dir = dirname(fileURLToPath(import.meta.url))
  const fileName = `${themeId}.png`
  const candidates = [
    join(dir, 'assets', 'storybook-themes', fileName),
    join(dir, '..', 'assets', 'storybook-themes', fileName),
    join(dir, '..', '..', 'assets', 'storybook-themes', fileName),
    join(process.cwd(), 'lib', 'assets', 'storybook-themes', fileName),
    join(process.cwd(), 'src', 'host', 'assets', 'storybook-themes', fileName),
  ]
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      const data = readFileSync(candidate)
      themeCoverCache.set(themeId, data)
      return data
    } catch { /* try next candidate */ }
  }
  return null
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StorybookError('请求必须为对象')
  return value as Record<string, unknown>
}

function id(body: Record<string, unknown>, key = 'bookId'): string {
  const value = body[key]
  if (typeof value !== 'string' || !/^[a-zA-Z0-9-]{1,120}$/.test(value)) throw new StorybookError(`${key} 格式无效`)
  return value
}

function integer(body: Record<string, unknown>, key: string, min = 1): number {
  const value = body[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new StorybookError(`${key} 格式无效`)
  return value
}

function boolean(body: Record<string, unknown>, key: string): boolean {
  if (typeof body[key] !== 'boolean') throw new StorybookError(`${key} 必须为布尔值`)
  return body[key]
}

export function registerStorybookRoutes({ storybooks }: ApiDeps, register: RegisterRoute) {
  const route = (suffix: string, method: string, handler: (body: Record<string, unknown>, request: Request) => unknown | Promise<unknown>, accepted = false) => {
    register(`/api/paipiange.storybook.${suffix}`, [method], async (request) => {
      try {
        let body: Record<string, unknown>
        if (method === 'GET') body = Object.fromEntries(new URL(request.url).searchParams)
        else {
          const text = await request.text()
          if (text.length > (suffix === 'upload' ? 14 * 1024 * 1024 : 64 * 1024)) throw new StorybookError('请求体过大', 413)
          try { body = object(JSON.parse(text)) } catch (error) { if (error instanceof StorybookError) throw error; throw new StorybookError('JSON 请求无效') }
        }
        const result = await handler(body, request)
        return result instanceof Response ? result : json(result, accepted ? 202 : 200)
      } catch (error) {
        if (error instanceof StorybookError) return json({ error: error.message, code: error.code }, error.status)
        return json({ error: '童话书操作失败，请刷新后重试', code: 'storybook_internal' }, 500)
      }
    })
  }
  route('list', 'GET', (body) => {
    const limit = body.limit === undefined ? 20 : Number(body.limit)
    const offset = body.offset === undefined ? 0 : Number(body.offset)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) throw new StorybookError('分页参数无效')
    const query = typeof body.query === 'string' ? body.query : ''
    if (query.length > 200) throw new StorybookError('搜索词过长')
    const sortRaw = typeof body.sort === 'string' ? body.sort : 'updated_desc'
    if (!['updated_desc', 'updated_asc', 'created_desc', 'title_asc'].includes(sortRaw)) throw new StorybookError('排序参数无效')
    const includeDeleted = body.includeDeleted === '1' || body.includeDeleted === 'true'
    return storybooks.list(limit, offset, query, sortRaw as StorybookSort, includeDeleted)
  })
  route('create', 'POST', (body) => {
    let initialConsent: { guardian: boolean; text: boolean; image: boolean; photo: boolean } | undefined
    if (body.consent !== undefined) {
      const c = object(body.consent)
      initialConsent = {
        guardian: boolean(c, 'guardian'),
        text: boolean(c, 'text'),
        image: boolean(c, 'image'),
        photo: boolean(c, 'photo'),
      }
    }
    return storybooks.create(body.settings, initialConsent)
  })
  route('detail', 'GET', (body) => storybooks.detail(id(body, 'id')))
  route('progress', 'GET', (body) => {
    const detail = storybooks.detail(id(body))
    return { ...detail.progress, pages: detail.pages, tasks: detail.tasks }
  })
  route('update', 'PATCH', (body) => storybooks.update(id(body), integer(body, 'expectedRevision'), body.settings))
  route('consent', 'POST', (body) => storybooks.consent(id(body), integer(body, 'expectedRevision'), {
    guardian: boolean(body, 'guardian'), text: boolean(body, 'text'), image: boolean(body, 'image'), photo: boolean(body, 'photo'),
  }))
  route('upload', 'POST', (body) => {
    if (body.purpose !== 'source' && body.purpose !== 'reference') throw new StorybookError('素材用途无效')
    return storybooks.upload(id(body), integer(body, 'expectedRevision'), body.purpose, body.dataUrl, boolean(body, 'guardian'))
  })
  route('source.remove', 'POST', (body) => storybooks.removeSource(id(body), integer(body, 'expectedRevision')))
  route('asset', 'GET', (body) => {
    const asset = storybooks.readAsset(id(body), id(body, 'id'))
    return new Response(new Uint8Array(asset.data), { headers: { 'Content-Type': asset.mimeType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
  })
  route('theme-cover', 'GET', (body) => {
    const themeId = typeof body.id === 'string' ? body.id.trim() : ''
    if (!THEME_COVER_IDS.has(themeId)) throw new StorybookError('主题封面不存在', 404, 'storybook_theme_not_found')
    const data = loadThemeCover(themeId)
    if (!data) throw new StorybookError('主题封面资源缺失', 404, 'storybook_theme_missing')
    return new Response(new Uint8Array(data), {
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })
  route('character.generate', 'POST', (body) => storybooks.generateCharacter(id(body), integer(body, 'expectedRevision'), id(body, 'clientRequestId')), true)
  route('reference.verify', 'POST', (body) => storybooks.generateCharacter(id(body), integer(body, 'expectedRevision'), id(body, 'clientRequestId'), true), true)
  route('character.lock', 'POST', (body) => storybooks.lock(id(body), integer(body, 'expectedRevision'), id(body, 'referenceAssetId')))
  route('character.unlock', 'POST', (body) => storybooks.unlock(id(body), integer(body, 'expectedRevision')))
  route('plan', 'POST', (body) => storybooks.plan(id(body), integer(body, 'expectedRevision'), id(body, 'clientRequestId'), boolean(body, 'replaceExisting')), true)
  route('plan.confirm', 'POST', (body) => storybooks.confirmPlan(id(body), integer(body, 'expectedRevision'), integer(body, 'planRevision')))
  route('prompt', 'PATCH', (body) => {
    if (typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 4000) throw new StorybookError('画面提示词须为 1–4000 字符')
    return storybooks.prompt(id(body), id(body, 'pageId'), integer(body, 'expectedRevision'), body.prompt)
  })
  route('page', 'PATCH', (body) => {
    const patch = object(body.patch)
    return storybooks.updatePage(id(body), id(body, 'pageId'), integer(body, 'expectedRevision'), patch)
  })
  route('page.revisions', 'GET', (body) => storybooks.listPageRevisions(id(body), id(body, 'pageId')))
  route('page.restore', 'POST', (body) => storybooks.restorePageRevision(id(body), id(body, 'pageId'), integer(body, 'revisionNo'), integer(body, 'expectedRevision')))
  route('page.reorder', 'POST', (body) => {
    if (!Array.isArray(body.orderedPageIds) || !body.orderedPageIds.length || body.orderedPageIds.length > 40) throw new StorybookError('排序页列表无效')
    const orderedPageIds = body.orderedPageIds.map((value) => id({ pageId: value }, 'pageId'))
    return storybooks.reorderPages(id(body), orderedPageIds, integer(body, 'expectedRevision'))
  })
  route('page.insert', 'POST', (body) => {
    const afterPageId = body.afterPageId === undefined || body.afterPageId === null ? null : id(body, 'afterPageId')
    return storybooks.insertPage(id(body), integer(body, 'expectedRevision'), {
      afterPageId,
      title: typeof body.title === 'string' ? body.title : undefined,
      text: typeof body.text === 'string' ? body.text : undefined,
      visualBrief: typeof body.visualBrief === 'string' ? body.visualBrief : undefined,
      prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
    })
  })
  route('page.delete', 'DELETE', (body) => storybooks.deletePage(id(body), id(body, 'pageId'), integer(body, 'expectedRevision')))
  route('duplicate', 'POST', (body) => storybooks.duplicate(id(body)))
  route('restore', 'POST', (body) => storybooks.restore(id(body)))
  route('purge', 'DELETE', (body) => storybooks.purge(id(body), id(body, 'confirmBookId')))
  route('exports', 'GET', (body) => ({ exports: storybooks.listExports(id(body)) }))
  route('export', 'POST', (body) => {
    const format = body.format
    if (format !== 'pdf' && format !== 'html' && format !== 'zip' && format !== 'markdown') throw new StorybookError('导出格式不受支持')
    const variant = body.variant === undefined ? 'full' : body.variant
    if (variant !== 'full' && variant !== 'images' && variant !== 'rendered-images') throw new StorybookError('导出包类型不受支持')
    const layout = body.layout === undefined ? undefined : body.layout
    if (layout !== undefined && layout !== 'portrait-4x5' && layout !== 'square') throw new StorybookError('导出排版比例不受支持')
    const bilingualMode = body.bilingualMode === undefined ? 'source' : body.bilingualMode
    if (bilingualMode !== 'source' && bilingualMode !== 'en-US' && bilingualMode !== 'bilingual') throw new StorybookError('导出语言模式不受支持')
    const allowDraft = body.allowDraft === true
    const includeAudio = body.includeAudio === true
    return storybooks.exportBook(id(body), {
      format: format as StorybookExportFormat,
      variant: variant as StorybookExportVariant,
      layout: layout as StorybookLayoutId | undefined,
      allowDraft,
      bilingualMode,
      includeAudio,
    })
  })
  route('tts.engines', 'GET', async () => ({ engines: await storybooks.listTtsEngines() }))
  route('tts.preview', 'POST', async (body) => {
    if (typeof body.text !== 'string' || !body.text.trim()) throw new StorybookError('试听文本不能为空')
    if (body.language !== 'zh-CN' && body.language !== 'en-US') throw new StorybookError('不支持的朗读语言')
    if (typeof body.voiceKey !== 'string' || !body.voiceKey.trim()) throw new StorybookError('缺少音色指纹 voiceKey')
    return storybooks.previewTts({ text: body.text, language: body.language, voiceKey: body.voiceKey })
  })
  route('translate', 'POST', (body) => {
    if (body.targetLanguage !== 'zh-CN' && body.targetLanguage !== 'en-US') throw new StorybookError('不支持的目标翻译语言')
    let pageIds: string[] | undefined
    if (body.pageIds !== undefined) {
      if (!Array.isArray(body.pageIds) || !body.pageIds.length || body.pageIds.length > 41) throw new StorybookError('翻译页列表须为 1–41 页')
      pageIds = body.pageIds.map((value) => id({ pageId: value }, 'pageId'))
    }
    return storybooks.translate(id(body), {
      pageIds,
      targetLanguage: body.targetLanguage as StorybookLanguage,
      protagonistAlias: typeof body.protagonistAlias === 'string' ? body.protagonistAlias : undefined,
      clientRequestId: id(body, 'clientRequestId'),
      force: body.force === true,
    })
  }, true)
  route('translation', 'PATCH', (body) => {
    if (body.language !== 'zh-CN' && body.language !== 'en-US') throw new StorybookError('不支持的译文语言')
    if (typeof body.title !== 'string' || typeof body.text !== 'string') throw new StorybookError('译文标题和正文必须为字符串')
    return storybooks.updateTranslation(id(body), id(body, 'pageId'), body.language, integer(body, 'expectedRevision'), {
      title: body.title,
      text: body.text,
    })
  })
  route('narrate', 'POST', async (body) => {
    if (body.language !== 'zh-CN' && body.language !== 'en-US') throw new StorybookError('不支持的朗读语言')
    if (typeof body.voiceKey !== 'string' || !body.voiceKey.trim()) throw new StorybookError('缺少音色指纹 voiceKey')
    let pageIds: string[] | undefined
    if (body.pageIds !== undefined) {
      if (!Array.isArray(body.pageIds) || !body.pageIds.length || body.pageIds.length > 41) throw new StorybookError('朗读页列表须为 1–41 页')
      pageIds = body.pageIds.map((value) => id({ pageId: value }, 'pageId'))
    }
    return storybooks.narrate(id(body), {
      pageIds,
      language: body.language as StorybookLanguage,
      voiceKey: body.voiceKey,
      clientRequestId: id(body, 'clientRequestId'),
      allowRemote: body.allowRemote === true,
      force: body.force === true,
    })
  }, true)
  route('reader', 'GET', (body) => storybooks.readerPayload(id(body)))
  route('reader.progress', 'POST', (body) => {
    const pageNo = integer(body, 'pageNo', 0)
    if (body.language !== 'zh-CN' && body.language !== 'en-US' && body.language !== 'bilingual') throw new StorybookError('阅读语言无效')
    if (body.mode !== 'single' && body.mode !== 'spread') throw new StorybookError('阅读模式无效')
    return storybooks.saveReaderProgress(id(body), {
      pageNo,
      language: body.language as StorybookDisplayLanguage,
      mode: body.mode as StorybookViewMode,
    })
  })
  route('export.download', 'GET', (body) => {
    const { record, data, mimeType } = storybooks.downloadExport(id(body, 'exportId'))
    return new Response(new Uint8Array(data), {
      headers: {
        'Content-Type': mimeType,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(record.fileName)}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  })
  route('export.open', 'POST', (body) => {
    const target = body.target
    if (target !== 'file' && target !== 'folder') throw new StorybookError('打开方式仅支持 file 或 folder')
    return storybooks.openExport(id(body, 'exportId'), target)
  })
  route('generate', 'POST', (body) => {
    let pageIds: string[] | undefined
    if (body.pageIds !== undefined) {
      if (!Array.isArray(body.pageIds) || !body.pageIds.length || body.pageIds.length > 21) throw new StorybookError('页列表须为 1–21 页')
      pageIds = body.pageIds.map((value) => id({ pageId: value }, 'pageId'))
    }
    return storybooks.generate(id(body), integer(body, 'planRevision'), id(body, 'clientRequestId'), pageIds, body.force === true, body.allowFirstVerify === true)
  }, true)
  route('regenerate', 'POST', (body) => storybooks.regenerate(id(body), id(body, 'pageId'), integer(body, 'expectedRevision'), id(body, 'clientRequestId')), true)
  route('tasks', 'POST', (body) => {
    if (body.action !== 'pause' && body.action !== 'resume' && body.action !== 'cancel' && body.action !== 'retry') throw new StorybookError('任务操作无效')
    return storybooks.control(id(body), body.action, body.pageId === undefined ? undefined : id(body, 'pageId'))
  })
  route('delete', 'DELETE', (body) => storybooks.delete(id(body), integer(body, 'expectedRevision')))
}
