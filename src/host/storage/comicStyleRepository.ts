import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { ComicStyleDefinition } from '../../shared/comic/types'

interface StyleRow {
  id: string
  name: string
  category: string
  schema_version: number
  style_json: string
  preview_asset_id: string | null
  is_favorite: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export class ComicStyleRepository {
  constructor(private readonly db: Database.Database) {}

  list(query?: string): ComicStyleDefinition[] {
    const q = query?.trim() ?? ''
    const rows = this.db.prepare(`
      SELECT * FROM comic_styles
      WHERE deleted_at IS NULL
        AND (@q = '' OR name LIKE @qPat ESCAPE '\\' OR category LIKE @qPat ESCAPE '\\' OR style_json LIKE @qPat ESCAPE '\\')
      ORDER BY is_favorite DESC, updated_at DESC
    `).all({
      q,
      qPat: q ? `%${escapeLike(q)}%` : '',
    }) as StyleRow[]
    return rows.map(mapStyleRow)
  }

  getById(id: string): ComicStyleDefinition | null {
    const row = this.db.prepare(
      'SELECT * FROM comic_styles WHERE id = ? AND deleted_at IS NULL',
    ).get(id) as StyleRow | undefined
    return row ? mapStyleRow(row) : null
  }

  findByName(name: string): ComicStyleDefinition | null {
    const row = this.db.prepare(
      'SELECT * FROM comic_styles WHERE LOWER(name) = LOWER(?) AND deleted_at IS NULL LIMIT 1',
    ).get(name.trim()) as StyleRow | undefined
    return row ? mapStyleRow(row) : null
  }

  create(style: Omit<ComicStyleDefinition, 'id' | 'isBuiltin' | 'createdAt' | 'updatedAt'> & { id?: string }): ComicStyleDefinition {
    const now = new Date().toISOString()
    const id = style.id?.trim() || `style-${randomUUID().slice(0, 12)}`
    const full: ComicStyleDefinition = {
      ...style,
      id,
      isBuiltin: false,
      schemaVersion: style.schemaVersion || 1,
      category: style.category?.trim() || '自定义',
      name: style.name.trim(),
      createdAt: now,
      updatedAt: now,
    }
    this.db.prepare(`
      INSERT INTO comic_styles (
        id, name, category, schema_version, style_json, preview_asset_id, is_favorite, created_at, updated_at
      ) VALUES (
        @id, @name, @category, @schemaVersion, @styleJson, @previewAssetId, @isFavorite, @now, @now
      )
    `).run({
      id: full.id,
      name: full.name,
      category: full.category,
      schemaVersion: full.schemaVersion,
      styleJson: JSON.stringify(full),
      previewAssetId: full.previewAssetId ?? null,
      isFavorite: full.isFavorite ? 1 : 0,
      now,
    })
    return this.getById(id)!
  }

  update(id: string, patch: Partial<Omit<ComicStyleDefinition, 'id' | 'isBuiltin' | 'createdAt'>>): ComicStyleDefinition | null {
    const existing = this.getById(id)
    if (!existing) return null
    const now = new Date().toISOString()
    const merged: ComicStyleDefinition = {
      ...existing,
      ...patch,
      id: existing.id,
      isBuiltin: false,
      name: (patch.name ?? existing.name).trim(),
      category: (patch.category ?? existing.category).trim() || '自定义',
      prompts: { ...existing.prompts, ...(patch.prompts ?? {}) },
      defaults: { ...existing.defaults, ...(patch.defaults ?? {}) },
      updatedAt: now,
    }
    this.db.prepare(`
      UPDATE comic_styles SET
        name = @name,
        category = @category,
        schema_version = @schemaVersion,
        style_json = @styleJson,
        preview_asset_id = @previewAssetId,
        is_favorite = @isFavorite,
        updated_at = @now
      WHERE id = @id AND deleted_at IS NULL
    `).run({
      id,
      name: merged.name,
      category: merged.category,
      schemaVersion: merged.schemaVersion || 1,
      styleJson: JSON.stringify(merged),
      previewAssetId: merged.previewAssetId ?? null,
      isFavorite: merged.isFavorite ? 1 : 0,
      now,
    })
    return this.getById(id)
  }

  softDelete(id: string): boolean {
    const res = this.db.prepare(
      'UPDATE comic_styles SET deleted_at = @now, updated_at = @now WHERE id = @id AND deleted_at IS NULL',
    ).run({ id, now: new Date().toISOString() })
    return res.changes === 1
  }
}

function mapStyleRow(row: StyleRow): ComicStyleDefinition {
  let parsed: Partial<ComicStyleDefinition> = {}
  try {
    parsed = JSON.parse(row.style_json) as Partial<ComicStyleDefinition>
  } catch {
    parsed = {}
  }
  return {
    id: row.id,
    schemaVersion: row.schema_version || 1,
    name: row.name,
    description: parsed.description ?? '',
    category: row.category || parsed.category || '自定义',
    isBuiltin: false,
    isFavorite: row.is_favorite === 1,
    previewAssetId: row.preview_asset_id ?? parsed.previewAssetId ?? null,
    colors: parsed.colors,
    lines: parsed.lines,
    characterProportion: parsed.characterProportion,
    forbidden: parsed.forbidden,
    referenceImages: Array.isArray(parsed.referenceImages) ? parsed.referenceImages : [],
    referenceAssetIds: Array.isArray(parsed.referenceAssetIds) ? parsed.referenceAssetIds : [],
    prompts: {
      positive: parsed.prompts?.positive ?? '',
      negative: parsed.prompts?.negative ?? '',
      character: parsed.prompts?.character,
      composition: parsed.prompts?.composition,
      copywriting: parsed.prompts?.copywriting,
    },
    defaults: {
      pageCount: parsed.defaults?.pageCount ?? 6,
      aspectRatio: parsed.defaults?.aspectRatio ?? '3:4',
      language: parsed.defaults?.language ?? 'zh-CN',
      dialogue: parsed.defaults?.dialogue ?? true,
      characterConsistency: parsed.defaults?.characterConsistency ?? true,
      textPlacement: parsed.defaults?.textPlacement ?? 'bottom',
    },
    workflowId: parsed.workflowId ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}
