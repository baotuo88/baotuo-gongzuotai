/**
 * Graphic studio (公众号) APIs: storyboard 拆页 + backend-persisted session.
 */

import { apiFetch, apiFetchBlob } from './client'
import type { GraphicSession, GraphicSessionPage, StoryboardResult } from './types'
import { parseArticleWorkflow, type ArticleArchetype, type ArticleLength, type ArticleStyle, type ArticleStylePreset } from '../../../shared/articleWorkflow'

export async function listGraphicArticleStylePresets(): Promise<ArticleStylePreset[]> {
  const data = await apiFetch<{ presets: ArticleStylePreset[] }>('.graphic.article-styles')
  return data.presets
}

export async function saveGraphicArticleStylePreset(input: {
  id?: string; name: string; style: ArticleStyle; styleInstruction: string; length: ArticleLength; archetype: ArticleArchetype
}): Promise<{ preset: ArticleStylePreset; presets: ArticleStylePreset[] }> {
  const { id, ...values } = input
  const data = await apiFetch<{ preset: ArticleStylePreset; presets: ArticleStylePreset[] }>(
    '.graphic.article-styles',
    { method: id ? 'PUT' : 'POST', body: JSON.stringify(id ? { id, ...values } : values) },
  )
  return data
}

export async function deleteGraphicArticleStylePreset(id: string): Promise<ArticleStylePreset[]> {
  const data = await apiFetch<{ presets: ArticleStylePreset[] }>('.graphic.article-styles', {
    method: 'DELETE', body: JSON.stringify({ id }),
  })
  return data.presets
}

export async function generateGraphicArticleStage(input: {
  expectedUpdatedAt?: string | null
  stage: number; topic: string; sourceText: string; previousDrafts: string[]; backendId: string; model?: string
  style: ArticleStyle; styleInstruction: string; length: ArticleLength; archetype: ArticleArchetype
}, signal?: AbortSignal): Promise<string> {
  const data = await apiFetch<{ text: string }>('.graphic.article-stage', { method: 'POST', body: JSON.stringify(input), signal })
  return data.text
}

export async function compareGraphicArticleStyles(input: {
  expectedUpdatedAt?: string | null
  stage: 7; topic: string; sourceText: string; previousDrafts: string[]; backendId: string; model?: string
  style: ArticleStyle; styleInstruction: string; length: ArticleLength; archetype: ArticleArchetype; styles: ArticleStyle[]
}, signal?: AbortSignal): Promise<Array<{ style: ArticleStyle; text: string; error: string }>> {
  const data = await apiFetch<{ variants: Array<{ style: ArticleStyle; text: string; error: string }> }>('.graphic.article-style-compare', {
    method: 'POST', body: JSON.stringify(input), signal,
  })
  return data.variants
}

export async function exportGraphicArticlePackage(expectedUpdatedAt?: string | null): Promise<Blob> {
  return apiFetchBlob('.graphic.article-package', { method: 'POST', body: JSON.stringify({ expectedUpdatedAt }) })
}

/** 调用文本模型把素材拆成多页图文分镜。 */
export async function generateStoryboard(input: {
  sourceText?: string
  extractedImageText?: string
  topic?: string
  pageCount?: number
  platform?: string
  provider?: string
  model?: string
  backendId?: string
}): Promise<StoryboardResult> {
  const data = await apiFetch<{ storyboard: StoryboardResult }>('.storyboard', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return data.storyboard
}

// ---- Graphic studio session persistence ----

interface RawGraphicSession {
  sourceText: string
  topic: string
  pageCount: number
  textPick: string
  imagePick: string
  storyboardJson: string | null
  pagesJson: string
  sessionId: string
  updatedAt?: string
  articleWorkflowJson?: string
}

function parseStoryboardJson(raw: string | null): StoryboardResult | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as unknown
    return value && typeof value === 'object' && Array.isArray((value as StoryboardResult).pages)
      ? (value as StoryboardResult)
      : null
  } catch {
    return null
  }
}

function parsePagesJson(raw: string): GraphicSessionPage[] {
  try {
    const value = JSON.parse(raw) as unknown
    if (!Array.isArray(value)) return []
    return value.filter((p): p is GraphicSessionPage => !!p && typeof p === 'object' && !!(p as GraphicSessionPage).page)
  } catch {
    return []
  }
}

/** 读取当前公众号会话（无会话时返回 null）。 */
export async function getGraphicSession(): Promise<GraphicSession | null> {
  const data = await apiFetch<{ session: RawGraphicSession | null }>('.graphic.session')
  const raw = data.session
  if (!raw) return null
  return {
    sourceText: raw.sourceText,
    topic: raw.topic,
    pageCount: raw.pageCount,
    textPick: raw.textPick,
    imagePick: raw.imagePick,
    storyboard: parseStoryboardJson(raw.storyboardJson),
    pages: parsePagesJson(raw.pagesJson),
    sessionId: raw.sessionId,
    updatedAt: raw.updatedAt,
    articleWorkflow: parseArticleWorkflow(raw.articleWorkflowJson),
  }
}

/** 保存公众号会话（UPSERT）。 */
export async function saveGraphicSession(session: GraphicSession, expectedUpdatedAt?: string | null): Promise<string | null> {
  const data = await apiFetch<{ ok: boolean; updatedAt?: string | null }>('.graphic.session', {
    method: 'PUT',
    body: JSON.stringify({
      sourceText: session.sourceText,
      topic: session.topic,
      pageCount: session.pageCount,
      textPick: session.textPick,
      imagePick: session.imagePick,
      storyboardJson: session.storyboard ? JSON.stringify(session.storyboard) : null,
      pagesJson: JSON.stringify(session.pages),
      sessionId: session.sessionId,
      articleWorkflowJson: JSON.stringify(session.articleWorkflow),
      ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }),
    }),
  })
  return data.updatedAt ?? null
}

/** 清除公众号会话。 */
export async function clearGraphicSession(): Promise<void> {
  await apiFetch<{ ok: boolean }>('.graphic.session', { method: 'DELETE' })
}
