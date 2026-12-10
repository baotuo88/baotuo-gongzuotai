import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type {
  ComicCharacterPreset,
  ComicDialogue,
  ComicErrorCode,
  ComicPanelRecord,
  ComicPanelStatus,
  ComicPanelVersion,
  ComicProjectRecord,
  ComicProjectSettings,
  ComicProjectStatus,
  ComicStage,
  ComicStoryboard,
  ComicStyleDefinition,
  ComicTextPlacement,
  ComicVisionAnalysis,
  ComicWorkflowRecord,
  ComfyWorkflowMapping,
  SourceBlock,
} from '../../shared/comic/types'

interface ProjectRow {
  id: string
  creation_id: string | null
  title: string
  description: string
  tags_json: string
  source_json: string
  vision_json: string | null
  settings_json: string
  style_snapshot_json: string
  plan_json: string | null
  status: ComicProjectStatus
  stage: ComicStage
  stage_detail: string
  error_code: ComicErrorCode | null
  error_message: string | null
  task_id: string | null
  version: number
  created_at: string
  updated_at: string
  deleted_at: string | null
}

interface PanelRow {
  id: string
  project_id: string
  panel_index: number
  scene: string
  caption: string
  dialogues_json: string
  prompt_json: string
  character_ids_json: string
  raw_asset_id: string | null
  composed_asset_id: string | null
  text_placement: ComicTextPlacement
  history_json: string
  status: ComicPanelStatus
  error_code: ComicErrorCode | null
  error_message: string | null
  attempt: number
  seed: number | null
  version: number
  created_at: string
  updated_at: string
}

interface WorkflowRow {
  id: string
  name: string
  purpose: ComicWorkflowRecord['purpose']
  backend_id: string | null
  workflow_json: string
  mapping_json: string
  capabilities_json: string
  enabled: number
  verified: number
  created_at: string
  updated_at: string
}

interface CharacterRow {
  id: string
  name: string
  description: string
  reference_asset_ids_json: string
  tags_json: string
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export class VersionConflictError extends Error {
  constructor(message = '作品已被其他操作修改，请刷新后重试') {
    super(message)
    this.name = 'VersionConflictError'
  }
}

export interface CreateComicProjectInput {
  id?: string
  creationId?: string | null
  title?: string
  description?: string
  tags?: string[]
  sourceBlocks: SourceBlock[]
  visionAnalysis?: ComicVisionAnalysis | null
  settings: ComicProjectSettings
  styleSnapshot: ComicStyleDefinition
  storyboard?: ComicStoryboard | null
  status?: ComicProjectStatus
  stage?: ComicStage
  stageDetail?: string
  taskId?: string | null
}

export class ComicRepository {
  constructor(private readonly db: Database.Database) {}

  createProject(input: CreateComicProjectInput): ComicProjectRecord {
    const now = new Date().toISOString()
    const id = input.id?.trim() || randomUUID()
    this.db.prepare(`
      INSERT INTO comic_projects (
        id, creation_id, title, description, tags_json, source_json, vision_json,
        settings_json, style_snapshot_json, plan_json, status, stage, stage_detail,
        error_code, error_message, task_id, version, created_at, updated_at
      ) VALUES (
        @id, @creationId, @title, @description, @tagsJson, @sourceJson, @visionJson,
        @settingsJson, @styleSnapshotJson, @planJson, @status, @stage, @stageDetail,
        NULL, NULL, @taskId, 1, @now, @now
      )
    `).run({
      id,
      creationId: input.creationId ?? null,
      title: input.title ?? '',
      description: input.description ?? '',
      tagsJson: JSON.stringify(input.tags ?? []),
      sourceJson: JSON.stringify(input.sourceBlocks ?? []),
      visionJson: input.visionAnalysis ? JSON.stringify(input.visionAnalysis) : null,
      settingsJson: JSON.stringify(input.settings),
      styleSnapshotJson: JSON.stringify(input.styleSnapshot),
      planJson: input.storyboard ? JSON.stringify(input.storyboard) : null,
      status: input.status ?? 'draft',
      stage: input.stage ?? 'idle',
      stageDetail: input.stageDetail ?? '',
      taskId: input.taskId ?? null,
      now,
    })
    return this.getProject(id)!
  }

  getProject(id: string, includeDeleted = false): ComicProjectRecord | null {
    const row = this.db.prepare(
      includeDeleted
        ? 'SELECT * FROM comic_projects WHERE id = ?'
        : 'SELECT * FROM comic_projects WHERE id = ? AND deleted_at IS NULL',
    ).get(id) as ProjectRow | undefined
    if (!row) return null
    const panels = this.listPanels(row.id)
    return mapProject(row, panels)
  }

  listProjects(limit = 50, offset = 0, query?: string): ComicProjectRecord[] {
    const q = query?.trim() ?? ''
    const rows = this.db.prepare(`
      SELECT * FROM comic_projects
      WHERE deleted_at IS NULL
        AND (@q = '' OR title LIKE @qPat ESCAPE '\\' OR description LIKE @qPat ESCAPE '\\' OR tags_json LIKE @qPat ESCAPE '\\')
      ORDER BY updated_at DESC
      LIMIT @limit OFFSET @offset
    `).all({
      q,
      qPat: q ? `%${escapeLike(q)}%` : '',
      limit: Math.min(Math.max(limit, 1), 200),
      offset: Math.max(offset, 0),
    }) as ProjectRow[]
    return rows.map((row) => mapProject(row, this.listPanels(row.id)))
  }

  /** 带乐观锁版本校验的项目更新（expectedVersion 不匹配时抛 VersionConflictError → HTTP 409）。 */
  updateProject(
    id: string,
    patch: {
      title?: string
      description?: string
      tags?: string[]
      sourceBlocks?: SourceBlock[]
      visionAnalysis?: ComicVisionAnalysis | null
      settings?: ComicProjectSettings
      storyboard?: ComicStoryboard | null
      status?: ComicProjectStatus
      stage?: ComicStage
      stageDetail?: string
      errorCode?: ComicErrorCode | null
      errorMessage?: string | null
      taskId?: string | null
      creationId?: string | null
    },
    expectedVersion?: number,
  ): ComicProjectRecord | null {
    return this.db.transaction(() => {
      const existing = this.getProject(id)
      if (!existing) return null
      if (expectedVersion !== undefined && existing.version !== expectedVersion) {
        throw new VersionConflictError(`版本冲突：当前版本为 v${existing.version}，请刷新后再保存`)
      }
      const now = new Date().toISOString()
      const res = this.db.prepare(`
        UPDATE comic_projects SET
          creation_id = @creationId,
          title = @title,
          description = @description,
          tags_json = @tagsJson,
          source_json = @sourceJson,
          vision_json = @visionJson,
          settings_json = @settingsJson,
          plan_json = @planJson,
          status = @status,
          stage = @stage,
          stage_detail = @stageDetail,
          error_code = @errorCode,
          error_message = @errorMessage,
          task_id = @taskId,
          version = version + 1,
          updated_at = @now
        WHERE id = @id AND deleted_at IS NULL AND version = @version
      `).run({
        id,
        version: existing.version,
        creationId: patch.creationId !== undefined ? patch.creationId : existing.creationId,
        title: patch.title !== undefined ? patch.title : existing.title,
        description: patch.description !== undefined ? patch.description : existing.description,
        tagsJson: JSON.stringify(patch.tags !== undefined ? patch.tags : existing.tags),
        sourceJson: JSON.stringify(patch.sourceBlocks !== undefined ? patch.sourceBlocks : existing.sourceBlocks),
        visionJson: patch.visionAnalysis !== undefined
          ? (patch.visionAnalysis ? JSON.stringify(patch.visionAnalysis) : null)
          : (existing.visionAnalysis ? JSON.stringify(existing.visionAnalysis) : null),
        settingsJson: JSON.stringify(patch.settings !== undefined ? patch.settings : existing.settings),
        planJson: patch.storyboard !== undefined
          ? (patch.storyboard ? JSON.stringify(patch.storyboard) : null)
          : (existing.storyboard ? JSON.stringify(existing.storyboard) : null),
        status: patch.status !== undefined ? patch.status : existing.status,
        stage: patch.stage !== undefined ? patch.stage : existing.stage,
        stageDetail: patch.stageDetail !== undefined ? patch.stageDetail : existing.stageDetail,
        errorCode: patch.errorCode !== undefined ? patch.errorCode : existing.errorCode,
        errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
        taskId: patch.taskId !== undefined ? patch.taskId : existing.taskId,
        now,
      })
      if (res.changes !== 1) throw new VersionConflictError()
      return this.getProject(id)
    })()
  }

  softDeleteProject(id: string): { deleted: boolean; candidateAssetIds: string[] } {
    return this.db.transaction(() => {
      const existing = this.getProject(id)
      if (!existing) return { deleted: false, candidateAssetIds: [] }
      const assetIds = new Set<string>()
      for (const panel of existing.panels) {
        if (panel.rawAssetId) assetIds.add(panel.rawAssetId)
        if (panel.composedAssetId) assetIds.add(panel.composedAssetId)
        for (const h of panel.history) {
          if (h.rawAssetId) assetIds.add(h.rawAssetId)
          if (h.composedAssetId) assetIds.add(h.composedAssetId)
        }
      }
      const res = this.db.prepare(
        'UPDATE comic_projects SET deleted_at = @now, updated_at = @now WHERE id = @id AND deleted_at IS NULL',
      ).run({ id, now: new Date().toISOString() })
      return { deleted: res.changes === 1, candidateAssetIds: [...assetIds] }
    })()
  }

  listPanels(projectId: string): ComicPanelRecord[] {
    const rows = this.db.prepare(
      'SELECT * FROM comic_panels WHERE project_id = ? ORDER BY panel_index ASC',
    ).all(projectId) as PanelRow[]
    return rows.map(mapPanel)
  }

  getPanel(projectId: string, panelIndex: number): ComicPanelRecord | null {
    const row = this.db.prepare(
      'SELECT * FROM comic_panels WHERE project_id = ? AND panel_index = ?',
    ).get(projectId, panelIndex) as PanelRow | undefined
    return row ? mapPanel(row) : null
  }

  /** 根据确认的分镜一次性同步创建/更新所有分镜记录（事务内完成）。 */
  syncPanelsFromStoryboard(
    projectId: string,
    storyboard: ComicStoryboard,
    textPlacement: ComicTextPlacement,
  ): ComicPanelRecord[] {
    return this.db.transaction(() => {
      const now = new Date().toISOString()
      const existing = new Map(this.listPanels(projectId).map((p) => [p.panelIndex, p]))
      const targetIndices = new Set(storyboard.pages.map((p) => p.index))
      for (const old of existing.values()) {
        if (!targetIndices.has(old.panelIndex)) {
          this.db.prepare('DELETE FROM comic_panels WHERE id = ?').run(old.id)
        }
      }
      for (const page of storyboard.pages) {
        const prev = existing.get(page.index)
        if (prev) {
          this.db.prepare(`
            UPDATE comic_panels SET
              scene = @scene,
              caption = @caption,
              dialogues_json = @dialoguesJson,
              prompt_json = @promptJson,
              character_ids_json = @characterIdsJson,
              text_placement = @textPlacement,
              updated_at = @now
            WHERE id = @id
          `).run({
            id: prev.id,
            scene: page.scene,
            caption: page.caption,
            dialoguesJson: JSON.stringify(page.dialogues),
            promptJson: JSON.stringify({ imagePrompt: page.imagePrompt, negativePrompt: page.negativePrompt }),
            characterIdsJson: JSON.stringify(page.characterIds),
            textPlacement,
            now,
          })
        } else {
          this.db.prepare(`
            INSERT INTO comic_panels (
              id, project_id, panel_index, scene, caption, dialogues_json, prompt_json,
              character_ids_json, raw_asset_id, composed_asset_id, text_placement,
              history_json, status, error_code, error_message, attempt, seed, version,
              created_at, updated_at
            ) VALUES (
              @id, @projectId, @panelIndex, @scene, @caption, @dialoguesJson, @promptJson,
              @characterIdsJson, NULL, NULL, @textPlacement,
              '[]', 'pending', NULL, NULL, 0, NULL, 1, @now, @now
            )
          `).run({
            id: randomUUID(),
            projectId,
            panelIndex: page.index,
            scene: page.scene,
            caption: page.caption,
            dialoguesJson: JSON.stringify(page.dialogues),
            promptJson: JSON.stringify({ imagePrompt: page.imagePrompt, negativePrompt: page.negativePrompt }),
            characterIdsJson: JSON.stringify(page.characterIds),
            textPlacement,
            now,
          })
        }
      }
      return this.listPanels(projectId)
    })()
  }

  /**
   * 更新单张分镜。
   * 当写入新的 rawAssetId 且旧图存在时，自动把旧版本压入 history，保证重绘不丢历史且失败保留原图。
   */
  updatePanel(
    projectId: string,
    panelIndex: number,
    patch: {
      scene?: string
      caption?: string
      dialogues?: ComicDialogue[]
      imagePrompt?: string
      negativePrompt?: string
      characterIds?: string[]
      rawAssetId?: string | null
      composedAssetId?: string | null
      textPlacement?: ComicTextPlacement
      status?: ComicPanelStatus
      errorCode?: ComicErrorCode | null
      errorMessage?: string | null
      attemptDelta?: number
      seed?: number | null
      preserveHistory?: boolean
    },
  ): ComicPanelRecord | null {
    return this.db.transaction(() => {
      const existing = this.getPanel(projectId, panelIndex)
      if (!existing) return null
      const now = new Date().toISOString()
      const history: ComicPanelVersion[] = [...existing.history]
      const replacingRaw =
        patch.preserveHistory !== false &&
        patch.rawAssetId !== undefined &&
        patch.rawAssetId !== null &&
        existing.rawAssetId !== null &&
        patch.rawAssetId !== existing.rawAssetId
      if (replacingRaw) {
        history.push({
          version: existing.version,
          rawAssetId: existing.rawAssetId,
          composedAssetId: existing.composedAssetId,
          prompt: existing.imagePrompt,
          seed: existing.seed,
          createdAt: existing.updatedAt,
        })
      }

      this.db.prepare(`
        UPDATE comic_panels SET
          scene = @scene,
          caption = @caption,
          dialogues_json = @dialoguesJson,
          prompt_json = @promptJson,
          character_ids_json = @characterIdsJson,
          raw_asset_id = @rawAssetId,
          composed_asset_id = @composedAssetId,
          text_placement = @textPlacement,
          history_json = @historyJson,
          status = @status,
          error_code = @errorCode,
          error_message = @errorMessage,
          attempt = attempt + @attemptDelta,
          seed = @seed,
          version = version + 1,
          updated_at = @now
        WHERE id = @id
      `).run({
        id: existing.id,
        scene: patch.scene !== undefined ? patch.scene : existing.scene,
        caption: patch.caption !== undefined ? patch.caption : existing.caption,
        dialoguesJson: JSON.stringify(patch.dialogues !== undefined ? patch.dialogues : existing.dialogues),
        promptJson: JSON.stringify({
          imagePrompt: patch.imagePrompt !== undefined ? patch.imagePrompt : existing.imagePrompt,
          negativePrompt: patch.negativePrompt !== undefined ? patch.negativePrompt : existing.negativePrompt,
        }),
        characterIdsJson: JSON.stringify(patch.characterIds !== undefined ? patch.characterIds : existing.characterIds),
        rawAssetId: patch.rawAssetId !== undefined ? patch.rawAssetId : existing.rawAssetId,
        composedAssetId: patch.composedAssetId !== undefined ? patch.composedAssetId : existing.composedAssetId,
        textPlacement: patch.textPlacement !== undefined ? patch.textPlacement : existing.textPlacement,
        historyJson: JSON.stringify(history.slice(-15)),
        status: patch.status !== undefined ? patch.status : existing.status,
        errorCode: patch.errorCode !== undefined ? patch.errorCode : existing.errorCode,
        errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
        attemptDelta: patch.attemptDelta ?? 0,
        seed: patch.seed !== undefined ? patch.seed : existing.seed,
        now,
      })
      return this.getPanel(projectId, panelIndex)
    })()
  }

  /** 按新顺序重排分镜（orderedPanelIds 必须是当前项目全部 panel id 的排列）。 */
  reorderPanels(projectId: string, orderedPanelIds: string[]): ComicPanelRecord[] {
    return this.db.transaction(() => {
      const current = this.listPanels(projectId)
      if (current.length !== orderedPanelIds.length) throw new Error('分镜重排数量不匹配')
      const byId = new Map(current.map((p) => [p.id, p]))
      for (const id of orderedPanelIds) {
        if (!byId.has(id)) throw new Error(`无效的分镜 ID: ${id}`)
      }
      const now = new Date().toISOString()
      // 先临时移到高位序号，避免 UNIQUE(project_id, panel_index) 冲突。
      orderedPanelIds.forEach((id, idx) => {
        this.db.prepare('UPDATE comic_panels SET panel_index = ? WHERE id = ?').run(10_000 + idx + 1, id)
      })
      orderedPanelIds.forEach((id, idx) => {
        this.db.prepare('UPDATE comic_panels SET panel_index = ?, updated_at = ? WHERE id = ?').run(idx + 1, now, id)
      })
      return this.listPanels(projectId)
    })()
  }

  /** 恢复分镜历史版本（把当前版本存入历史，切换为选定历史版本）。 */
  restorePanelVersion(projectId: string, panelIndex: number, targetVersion: number): ComicPanelRecord | null {
    const existing = this.getPanel(projectId, panelIndex)
    if (!existing) return null
    const found = existing.history.find((h) => h.version === targetVersion)
    if (!found) return null
    return this.updatePanel(projectId, panelIndex, {
      rawAssetId: found.rawAssetId,
      composedAssetId: found.composedAssetId,
      imagePrompt: found.prompt,
      seed: found.seed,
      status: found.rawAssetId ? 'completed' : existing.status,
      errorCode: null,
      errorMessage: null,
    })
  }

  // ---- ComfyUI Workflows ----

  listWorkflows(backendId?: string): ComicWorkflowRecord[] {
    const rows = (backendId
      ? this.db.prepare('SELECT * FROM comic_workflows WHERE backend_id = ? OR backend_id IS NULL ORDER BY updated_at DESC').all(backendId)
      : this.db.prepare('SELECT * FROM comic_workflows ORDER BY updated_at DESC').all()) as WorkflowRow[]
    return rows.map(mapWorkflow)
  }

  getWorkflow(id: string): ComicWorkflowRecord | null {
    const row = this.db.prepare('SELECT * FROM comic_workflows WHERE id = ?').get(id) as WorkflowRow | undefined
    return row ? mapWorkflow(row) : null
  }

  saveWorkflow(input: {
    id?: string
    name: string
    purpose: ComicWorkflowRecord['purpose']
    backendId?: string | null
    workflow: Record<string, unknown>
    mapping: ComfyWorkflowMapping
    capabilities: ComicWorkflowRecord['capabilities']
    enabled?: boolean
    verified?: boolean
  }): ComicWorkflowRecord {
    const now = new Date().toISOString()
    const existing = input.id ? this.getWorkflow(input.id) : null
    if (existing) {
      this.db.prepare(`
        UPDATE comic_workflows SET
          name = @name,
          purpose = @purpose,
          backend_id = @backendId,
          workflow_json = @workflowJson,
          mapping_json = @mappingJson,
          capabilities_json = @capabilitiesJson,
          enabled = @enabled,
          verified = @verified,
          updated_at = @now
        WHERE id = @id
      `).run({
        id: existing.id,
        name: input.name.trim(),
        purpose: input.purpose,
        backendId: input.backendId ?? null,
        workflowJson: JSON.stringify(input.workflow),
        mappingJson: JSON.stringify(input.mapping),
        capabilitiesJson: JSON.stringify(input.capabilities),
        enabled: (input.enabled ?? existing.enabled) ? 1 : 0,
        verified: (input.verified ?? existing.verified) ? 1 : 0,
        now,
      })
      return this.getWorkflow(existing.id)!
    }
    const id = input.id?.trim() || `wf-${randomUUID().slice(0, 12)}`
    this.db.prepare(`
      INSERT INTO comic_workflows (
        id, name, purpose, backend_id, workflow_json, mapping_json,
        capabilities_json, enabled, verified, created_at, updated_at
      ) VALUES (
        @id, @name, @purpose, @backendId, @workflowJson, @mappingJson,
        @capabilitiesJson, @enabled, @verified, @now, @now
      )
    `).run({
      id,
      name: input.name.trim(),
      purpose: input.purpose,
      backendId: input.backendId ?? null,
      workflowJson: JSON.stringify(input.workflow),
      mappingJson: JSON.stringify(input.mapping),
      capabilitiesJson: JSON.stringify(input.capabilities),
      enabled: (input.enabled ?? false) ? 1 : 0,
      verified: (input.verified ?? false) ? 1 : 0,
      now,
    })
    return this.getWorkflow(id)!
  }

  deleteWorkflow(id: string): boolean {
    return this.db.prepare('DELETE FROM comic_workflows WHERE id = ?').run(id).changes === 1
  }

  // ---- Fixed Character Library (P1) ----

  listCharacters(): ComicCharacterPreset[] {
    const rows = this.db.prepare(
      'SELECT * FROM comic_characters WHERE deleted_at IS NULL ORDER BY updated_at DESC',
    ).all() as CharacterRow[]
    return rows.map(mapCharacter)
  }

  getCharacter(id: string): ComicCharacterPreset | null {
    const row = this.db.prepare(
      'SELECT * FROM comic_characters WHERE id = ? AND deleted_at IS NULL',
    ).get(id) as CharacterRow | undefined
    return row ? mapCharacter(row) : null
  }

  saveCharacter(input: {
    id?: string
    name: string
    description: string
    referenceAssetIds?: string[]
    tags?: string[]
  }): ComicCharacterPreset {
    const now = new Date().toISOString()
    const existing = input.id ? this.getCharacter(input.id) : null
    if (existing) {
      this.db.prepare(`
        UPDATE comic_characters SET
          name = @name,
          description = @description,
          reference_asset_ids_json = @refs,
          tags_json = @tags,
          updated_at = @now
        WHERE id = @id
      `).run({
        id: existing.id,
        name: input.name.trim(),
        description: input.description.trim(),
        refs: JSON.stringify(input.referenceAssetIds ?? existing.referenceAssetIds),
        tags: JSON.stringify(input.tags ?? existing.tags),
        now,
      })
      return this.getCharacter(existing.id)!
    }
    const id = input.id?.trim() || `char-${randomUUID().slice(0, 10)}`
    this.db.prepare(`
      INSERT INTO comic_characters (
        id, name, description, reference_asset_ids_json, tags_json, created_at, updated_at
      ) VALUES (@id, @name, @description, @refs, @tags, @now, @now)
    `).run({
      id,
      name: input.name.trim(),
      description: input.description.trim(),
      refs: JSON.stringify(input.referenceAssetIds ?? []),
      tags: JSON.stringify(input.tags ?? []),
      now,
    })
    return this.getCharacter(id)!
  }

  deleteCharacter(id: string): boolean {
    return this.db.prepare(
      'UPDATE comic_characters SET deleted_at = @now, updated_at = @now WHERE id = @id AND deleted_at IS NULL',
    ).run({ id, now: new Date().toISOString() }).changes === 1
  }
}

function mapProject(row: ProjectRow, panels: ComicPanelRecord[]): ComicProjectRecord {
  return {
    id: row.id,
    creationId: row.creation_id,
    title: row.title,
    description: row.description,
    tags: parseJson(row.tags_json, []),
    sourceBlocks: parseJson(row.source_json, []),
    visionAnalysis: row.vision_json ? parseJson(row.vision_json, null) : null,
    settings: parseJson(row.settings_json, {} as ComicProjectSettings),
    styleSnapshot: parseJson(row.style_snapshot_json, {} as ComicStyleDefinition),
    storyboard: row.plan_json ? parseJson(row.plan_json, null) : null,
    status: row.status,
    stage: row.stage,
    stageDetail: row.stage_detail,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    taskId: row.task_id,
    version: row.version,
    panels,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  }
}

function mapPanel(row: PanelRow): ComicPanelRecord {
  const promptObj = parseJson<{ imagePrompt?: string; negativePrompt?: string }>(row.prompt_json, {})
  return {
    id: row.id,
    projectId: row.project_id,
    panelIndex: row.panel_index,
    scene: row.scene,
    caption: row.caption,
    dialogues: parseJson(row.dialogues_json, []),
    imagePrompt: promptObj.imagePrompt ?? '',
    negativePrompt: promptObj.negativePrompt ?? '',
    characterIds: parseJson(row.character_ids_json, []),
    rawAssetId: row.raw_asset_id,
    composedAssetId: row.composed_asset_id,
    textPlacement: row.text_placement,
    history: parseJson(row.history_json, []),
    status: row.status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    attempt: row.attempt,
    seed: row.seed,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapWorkflow(row: WorkflowRow): ComicWorkflowRecord {
  return {
    id: row.id,
    name: row.name,
    purpose: row.purpose,
    backendId: row.backend_id,
    workflow: parseJson(row.workflow_json, {}),
    mapping: parseJson(row.mapping_json, {} as ComfyWorkflowMapping),
    capabilities: parseJson(row.capabilities_json, ['textToImage']),
    enabled: row.enabled === 1,
    verified: row.verified === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapCharacter(row: CharacterRow): ComicCharacterPreset {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    referenceAssetIds: parseJson(row.reference_asset_ids_json, []),
    tags: parseJson(row.tags_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}
