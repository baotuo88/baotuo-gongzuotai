import type {
  StorybookDetail, StorybookDisplayLanguage, StorybookExportFormat, StorybookExportRecord,
  StorybookExportVariant, StorybookLanguage, StorybookLayoutId, StorybookLibraryItem,
  StorybookPagePatch, StorybookPageRecord, StorybookPageRevision, StorybookReaderPayload,
  StorybookReaderProgress, StorybookRecord, StorybookSettings, StorybookSort,
  StorybookTtsEngineStatus, StorybookViewMode,
} from '../../../shared/storybook/types'
import { apiFetch, BASE } from './client'

type Revision = { bookId: string; expectedRevision: number }
type Request = Revision & { clientRequestId: string }
type Tasks = { taskIds: string[] }
const send = <T>(path: string, body: object, method = 'POST') => apiFetch<T>(`.storybook.${path}`, { method, body: JSON.stringify(body) })

export const listStorybooks = (
  limit = 20,
  offset = 0,
  query = '',
  signal?: AbortSignal,
  sort: StorybookSort = 'updated_desc',
  includeDeleted = false,
) => apiFetch<{ items: StorybookLibraryItem[]; total: number }>(
  `.storybook.list?${new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
    query,
    ...(sort !== 'updated_desc' ? { sort } : {}),
    ...(includeDeleted ? { includeDeleted: '1' } : {}),
  })}`,
  { signal },
)
export const getStorybook = (id: string, signal?: AbortSignal) => apiFetch<StorybookDetail>(`.storybook.detail?id=${encodeURIComponent(id)}`, { signal })
export const createStorybook = (
  settings: StorybookSettings,
  consent?: { guardian: boolean; text: boolean; image: boolean; photo: boolean },
) => send<StorybookRecord>('create', consent ? { settings, consent } : { settings })
export const updateStorybook = (input: Revision & { settings: StorybookSettings }) => send<StorybookRecord>('update', input, 'PATCH')
export const consentStorybook = (input: Revision & { guardian: boolean; text: boolean; image: boolean; photo: boolean }) => send<StorybookRecord>('consent', input)
export const uploadStorybook = (input: Revision & { purpose: 'source' | 'reference'; dataUrl: string; guardian: true }) => send<StorybookRecord>('upload', input)
export const removeStorybookSource = (input: Revision) => send<StorybookRecord>('source.remove', input)
export const generateStorybookCharacter = (input: Request) => send<Tasks>('character.generate', input)
export const lockStorybookCharacter = (input: Revision & { referenceAssetId: string }) => send<StorybookRecord>('character.lock', input)
export const unlockStorybookCharacter = (input: Revision) => send<StorybookRecord>('character.unlock', input)
export const planStorybook = (input: Request & { replaceExisting: boolean }) => send<Tasks>('plan', input)
export const confirmStorybookPlan = (input: Revision & { planRevision: number }) => send<StorybookRecord>('plan.confirm', input)
export const updateStorybookPrompt = (input: Revision & { pageId: string; prompt: string }) => send<StorybookRecord>('prompt', input, 'PATCH')
export const updateStorybookPage = (input: Revision & { pageId: string; patch: StorybookPagePatch }) => send<StorybookRecord>('page', input, 'PATCH')
export const listStorybookPageRevisions = (bookId: string, pageId: string) => apiFetch<{ revisions: StorybookPageRevision[]; totalImageBytes: number }>(`.storybook.page.revisions?${new URLSearchParams({ bookId, pageId })}`)
export const restoreStorybookPageRevision = (input: Revision & { pageId: string; revisionNo: number }) => send<StorybookRecord>('page.restore', input)
export const reorderStorybookPages = (input: Revision & { orderedPageIds: string[] }) => send<StorybookRecord>('page.reorder', input)
export const insertStorybookPage = (input: Revision & { afterPageId?: string | null; title?: string; text?: string; visualBrief?: string; prompt?: string }) => send<{ book: StorybookRecord; page: StorybookPageRecord }>('page.insert', input)
export const deleteStorybookPage = (input: Revision & { pageId: string }) => send<StorybookRecord>('page.delete', input, 'DELETE')
export const duplicateStorybook = (bookId: string) => send<StorybookRecord>('duplicate', { bookId })
export const restoreStorybook = (bookId: string) => send<StorybookRecord>('restore', { bookId })
export const purgeStorybook = (bookId: string) => send<{ ok: true; deletedAssets: number; retainedSharedAssets: number; deletedExports: number }>('purge', { bookId, confirmBookId: bookId }, 'DELETE')
export const exportStorybook = (input: {
  bookId: string
  format: StorybookExportFormat
  variant?: StorybookExportVariant
  layout?: StorybookLayoutId
  allowDraft?: boolean
  bilingualMode?: 'source' | 'en-US' | 'bilingual'
  includeAudio?: boolean
}) => send<StorybookExportRecord>('export', input)
export const listStorybookExports = (bookId: string) => apiFetch<{ exports: StorybookExportRecord[] }>(`.storybook.exports?${new URLSearchParams({ bookId })}`)
export const storybookExportDownloadUrl = (exportId: string) => `${BASE}.storybook.export.download?${new URLSearchParams({ exportId })}`
export const openStorybookExport = (exportId: string, target: 'file' | 'folder') => send<{ ok: true; target: 'file' | 'folder'; fileName: string }>('export.open', { exportId, target })
export const listStorybookTtsEngines = () => apiFetch<{ engines: StorybookTtsEngineStatus[] }>('.storybook.tts.engines')
export const previewStorybookTts = (input: { text: string; language: StorybookLanguage; voiceKey: string }) => send<{ mimeType: string; durationMs: number; isLocal: boolean; dataUrl: string }>('tts.preview', input)
export const translateStorybook = (input: { bookId: string; targetLanguage: StorybookLanguage; pageIds?: string[]; protagonistAlias?: string; clientRequestId: string; force?: boolean }) => send<Tasks & { accepted: number; skipped: number }>('translate', input)
export const updateStorybookTranslation = (input: Revision & { pageId: string; language: StorybookLanguage; title: string; text: string }) => send<StorybookRecord>('translation', input, 'PATCH')
export const narrateStorybook = (input: { bookId: string; language: StorybookLanguage; voiceKey: string; pageIds?: string[]; clientRequestId: string; allowRemote?: boolean; force?: boolean }) => send<Tasks & { accepted: number; skipped: number }>('narrate', input)
export const getStorybookReader = (bookId: string) => apiFetch<StorybookReaderPayload>(`.storybook.reader?${new URLSearchParams({ bookId })}`)
export const saveStorybookReaderProgress = (input: { bookId: string; pageNo: number; language: StorybookDisplayLanguage; mode: StorybookViewMode }) => send<StorybookReaderProgress>('reader.progress', input)
export const generateStorybook = (input: {
  bookId: string
  planRevision: number
  clientRequestId: string
  pageIds?: string[]
  allowFirstVerify?: boolean
}) => send<Tasks & { accepted: number; skipped: number }>('generate', input)
export const regenerateStorybookPage = (input: Request & { pageId: string }) => send<Tasks>('regenerate', input)
export const verifyStorybookReference = (input: Request) => send<Tasks>('reference.verify', input)
export const controlStorybookTasks = (bookId: string, action: 'pause' | 'resume' | 'cancel' | 'retry', pageId?: string) => send<{ changed: number }>('tasks', { bookId, action, ...(pageId ? { pageId } : {}) })
export const deleteStorybook = (input: Revision) => send<{ ok: true }>('delete', input, 'DELETE')
export const storybookAssetUrl = (bookId: string, id: string) => `${BASE}.storybook.asset?${new URLSearchParams({ bookId, id })}`
export const storybookThemeCoverUrl = (themeId: string) => `${BASE}.storybook.theme-cover?${new URLSearchParams({ id: themeId })}`
