import {
  BUILTIN_COMIC_STYLES,
  DEFAULT_COMIC_STYLE_ID,
  getBuiltinStyleById,
} from '../../shared/comic/builtinStyles'
import type { ComicStyleDefinition, ComicStyleSelection } from '../../shared/comic/types'
import type { AssetRepository } from '../storage/assetRepository'
import type { ComicStyleRepository } from '../storage/comicStyleRepository'
import {
  buildStyleExportZip,
  parseStyleJsonString,
  parseStyleMarkdownOrText,
  parseStyleZip,
  type StyleImportPreview,
} from './StyleImporter'
import { validateStyleJson } from './StyleValidator'
import { ComicError } from './types'

export class StyleService {
  constructor(
    private readonly styles: ComicStyleRepository,
    private readonly assets: AssetRepository,
  ) {}

  listAll(query?: string): { builtin: ComicStyleDefinition[]; saved: ComicStyleDefinition[] } {
    const q = query?.trim().toLowerCase() ?? ''
    const builtin = q
      ? BUILTIN_COMIC_STYLES.filter((s) =>
        `${s.name} ${s.description} ${s.category} ${s.prompts.positive}`.toLowerCase().includes(q),
      )
      : [...BUILTIN_COMIC_STYLES]
    const saved = this.styles.list(query)
    return { builtin, saved }
  }

  getById(id: string): ComicStyleDefinition | null {
    return getBuiltinStyleById(id) ?? this.styles.getById(id)
  }

  createStyle(input: unknown): ComicStyleDefinition {
    const checked = validateStyleJson(input)
    if (!checked.ok) {
      throw new ComicError('STYLE_INVALID', checked.errors.join('；'), 400)
    }
    const rawObj = input as Record<string, unknown>
    const referenceAssetIds = Array.isArray(rawObj.referenceAssetIds)
      ? rawObj.referenceAssetIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0).slice(0, 5)
      : []
    const workflowId = typeof rawObj.workflowId === 'string' && rawObj.workflowId.trim() ? rawObj.workflowId.trim() : null
    const previewAssetId = typeof rawObj.previewAssetId === 'string' && rawObj.previewAssetId.trim() ? rawObj.previewAssetId.trim() : null
    return this.styles.create({
      ...checked.data.style,
      referenceAssetIds,
      workflowId,
      previewAssetId,
    })
  }

  updateStyle(id: string, patch: Record<string, unknown>): ComicStyleDefinition {
    if (getBuiltinStyleById(id)) {
      throw new ComicError('STYLE_INVALID', '内置画风不可直接修改，请先「复制为我的风格」再编辑', 403)
    }
    const existing = this.styles.getById(id)
    if (!existing) throw new ComicError('STYLE_INVALID', '风格不存在', 404)

    const mergedCandidate = {
      schemaVersion: 1,
      name: patch.name ?? existing.name,
      description: patch.description ?? existing.description,
      category: patch.category ?? existing.category,
      colors: patch.colors ?? existing.colors,
      lines: patch.lines ?? existing.lines,
      characterProportion: patch.characterProportion ?? existing.characterProportion,
      forbidden: patch.forbidden ?? existing.forbidden,
      referenceImages: patch.referenceImages ?? existing.referenceImages,
      prompts: { ...existing.prompts, ...((patch.prompts as Record<string, unknown>) ?? {}) },
      defaults: { ...existing.defaults, ...((patch.defaults as Record<string, unknown>) ?? {}) },
    }
    const checked = validateStyleJson(mergedCandidate)
    if (!checked.ok) throw new ComicError('STYLE_INVALID', checked.errors.join('；'), 400)

    const updated = this.styles.update(id, {
      ...checked.data.style,
      ...(patch.isFavorite !== undefined ? { isFavorite: Boolean(patch.isFavorite) } : {}),
      ...(patch.referenceAssetIds !== undefined
        ? {
          referenceAssetIds: Array.isArray(patch.referenceAssetIds)
            ? patch.referenceAssetIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).slice(0, 5)
            : [],
        }
        : {}),
      ...(patch.workflowId !== undefined ? { workflowId: typeof patch.workflowId === 'string' && patch.workflowId.trim() ? patch.workflowId.trim() : null } : {}),
      ...(patch.previewAssetId !== undefined ? { previewAssetId: typeof patch.previewAssetId === 'string' && patch.previewAssetId.trim() ? patch.previewAssetId.trim() : null } : {}),
    })
    if (!updated) throw new ComicError('STYLE_INVALID', '风格更新失败', 404)
    return updated
  }

  deleteStyle(id: string): boolean {
    if (getBuiltinStyleById(id)) {
      throw new ComicError('STYLE_INVALID', '内置画风不能删除', 403)
    }
    return this.styles.softDelete(id)
  }

  duplicateStyle(sourceId: string, customName?: string): ComicStyleDefinition {
    const source = this.getById(sourceId)
    if (!source) throw new ComicError('STYLE_INVALID', '源风格不存在', 404)
    const name = customName?.trim() || `${source.name}（副本）`
    return this.styles.create({
      schemaVersion: 1,
      name,
      description: source.description,
      category: source.isBuiltin ? '复制自内置' : source.category,
      colors: source.colors,
      lines: source.lines,
      characterProportion: source.characterProportion,
      forbidden: source.forbidden,
      referenceImages: [...source.referenceImages],
      referenceAssetIds: [...(source.referenceAssetIds ?? [])],
      prompts: { ...source.prompts },
      defaults: { ...source.defaults },
      workflowId: source.workflowId ?? null,
      previewAssetId: source.previewAssetId ?? null,
    })
  }

  /** 解析并预览待导入风格（不落库），包含冲突检测。 */
  previewImport(input: {
    format: 'md' | 'txt' | 'json' | 'zip'
    textContent?: string
    zipBytes?: Buffer
  }): {
    preview: Omit<StyleImportPreview, 'referenceFiles'> & { referenceCount: number }
    conflictStyleId: string | null
    conflictStyleName: string | null
    rawPreview: StyleImportPreview
  } {
    let parsed: StyleImportPreview
    if (input.format === 'zip') {
      if (!input.zipBytes || input.zipBytes.length === 0) {
        throw new ComicError('STYLE_INVALID', '缺少 ZIP 文件内容', 400)
      }
      parsed = parseStyleZip(input.zipBytes)
    } else if (input.format === 'json') {
      parsed = parseStyleJsonString(input.textContent ?? '')
    } else {
      parsed = parseStyleMarkdownOrText(input.textContent ?? '', input.format)
    }

    const existing = this.styles.findByName(parsed.style.name)
    return {
      preview: {
        format: parsed.format,
        style: parsed.style,
        warnings: parsed.warnings,
        referenceCount: parsed.referenceFiles.length,
      },
      conflictStyleId: existing?.id ?? null,
      conflictStyleName: existing?.name ?? null,
      rawPreview: parsed,
    }
  }

  /** 确认导入风格：落盘安全参考图资产并按冲突策略（save-as-new / overwrite）保存。 */
  confirmImport(input: {
    format: 'md' | 'txt' | 'json' | 'zip'
    textContent?: string
    zipBytes?: Buffer
    overrideStyle?: Record<string, unknown>
    conflictStrategy?: 'save-as-new' | 'overwrite'
  }): { style: ComicStyleDefinition; warnings: string[] } {
    const inspected = this.previewImport(input)
    const refAssetIds: string[] = []
    for (const ref of inspected.rawPreview.referenceFiles) {
      const saved = this.assets.save({
        kind: 'image',
        name: `style-ref-${ref.path.split('/').pop() ?? 'image.png'}`,
        mimeType: ref.mimeType,
        data: ref.data,
        tags: ['comic-style-ref'],
      })
      refAssetIds.push(saved.id)
    }

    const baseStyle = {
      ...inspected.rawPreview.style,
      ...(input.overrideStyle ?? {}),
      prompts: {
        ...inspected.rawPreview.style.prompts,
        ...((input.overrideStyle?.prompts as Record<string, unknown>) ?? {}),
      },
      defaults: {
        ...inspected.rawPreview.style.defaults,
        ...((input.overrideStyle?.defaults as Record<string, unknown>) ?? {}),
      },
    }

    const checked = validateStyleJson(baseStyle)
    if (!checked.ok) throw new ComicError('STYLE_INVALID', checked.errors.join('；'), 400)

    const existing = this.styles.findByName(checked.data.style.name)
    if (existing && input.conflictStrategy === 'overwrite') {
      const updated = this.styles.update(existing.id, {
        ...checked.data.style,
        referenceAssetIds: refAssetIds.length > 0 ? refAssetIds : existing.referenceAssetIds,
      })!
      return { style: updated, warnings: inspected.rawPreview.warnings }
    }

    const finalName = existing
      ? `${checked.data.style.name}（导入 ${new Date().toISOString().slice(5, 16).replace('T', ' ')}）`
      : checked.data.style.name

    const created = this.styles.create({
      ...checked.data.style,
      name: finalName,
      referenceAssetIds: refAssetIds,
    })
    return { style: created, warnings: inspected.rawPreview.warnings }
  }

  exportStyleZip(id: string, includeReferenceImages = true): { fileName: string; data: Uint8Array } {
    const style = this.getById(id)
    if (!style) throw new ComicError('STYLE_INVALID', '风格不存在', 404)
    return buildStyleExportZip(style, this.assets, includeReferenceImages)
  }

  /** 根据用户本次选择生成不可变的风格快照（保存在作品记录内，防止后续编辑影响历史作品）。 */
  resolveStyleSnapshot(selection: ComicStyleSelection): ComicStyleDefinition {
    if (selection.mode === 'custom') {
      const desc = selection.description?.trim() || selection.positivePrompt?.trim() || ''
      if (!desc) {
        throw new ComicError('STYLE_INVALID', '自定义画风请至少填写一句话画风描述或正向提示词', 400)
      }
      const fallback = getBuiltinStyleById(DEFAULT_COMIC_STYLE_ID)!
      return {
        id: 'custom-inline',
        schemaVersion: 1,
        name: desc.slice(0, 24),
        description: desc,
        category: '本次自定义',
        isBuiltin: false,
        colors: selection.colors?.trim() || undefined,
        lines: selection.lines?.trim() || undefined,
        characterProportion: selection.characterProportion?.trim() || undefined,
        forbidden: selection.forbidden?.trim() || undefined,
        referenceImages: [],
        referenceAssetIds: selection.referenceAssetIds?.slice(0, 5) ?? [],
        prompts: {
          positive: selection.positivePrompt?.trim() || desc,
          negative: selection.negativePrompt?.trim() || fallback.prompts.negative,
          character: selection.characterNote?.trim() || fallback.prompts.character,
          composition: selection.compositionNote?.trim() || fallback.prompts.composition,
          copywriting: selection.copywritingNote?.trim() || fallback.prompts.copywriting,
        },
        defaults: { ...fallback.defaults },
        workflowId: selection.workflowId ?? null,
      }
    }

    const id = selection.styleId?.trim() || DEFAULT_COMIC_STYLE_ID
    const found = this.getById(id)
    if (!found) {
      throw new ComicError('STYLE_INVALID', `未找到指定画风：${id}`, 404)
    }
    return JSON.parse(JSON.stringify(found)) as ComicStyleDefinition
  }
}
