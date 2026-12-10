import { FloppyDisk, Sparkle, Trash, UploadSimple } from '@phosphor-icons/react'
import { useRef, useState } from 'react'
import {
  analyzeComicStyleApi,
  assetUrl,
  createComicStyle,
  updateComicStyle,
  uploadComicImage,
} from '../hostClient'
import { extractImageFilesFromClipboard } from '../pasteImages'
import type { ComicStyleDefinition, ComicStyleSelection, ComicToast } from './types'

export function CustomStyleEditor({
  selection,
  onChange,
  editingStyle,
  onCancelEdit,
  onSavedStyle,
  textBackendId,
  textModel,
  visionBackendId,
  visionModel,
  onToast,
}: {
  selection: ComicStyleSelection
  onChange: (next: ComicStyleSelection) => void
  editingStyle: ComicStyleDefinition | null
  onCancelEdit: () => void
  onSavedStyle: (style: ComicStyleDefinition) => void
  textBackendId?: string
  textModel?: string
  visionBackendId?: string
  visionModel?: string
  onToast: ComicToast
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [styleName, setStyleName] = useState(editingStyle?.name ?? '')
  const [analyzing, setAnalyzing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showPromptDetails, setShowPromptDetails] = useState(Boolean(editingStyle))

  const refs = selection.referenceAssetIds ?? []

  const uploadRefs = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith('image/'))
    if (!imgs.length) return
    if (refs.length + imgs.length > 5) {
      onToast('画风参考图最多上传 5 张', 'warning')
      return
    }
    const added: string[] = []
    try {
      for (const f of imgs) {
        const asset = await uploadComicImage(f, f.name || `style-ref-${Date.now()}.png`, 'style')
        added.push(asset.id)
      }
      onChange({ ...selection, mode: 'custom', referenceAssetIds: [...refs, ...added] })
      onToast(`已添加 ${added.length} 张画风参考图`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '参考图上传失败', 'warning')
    }
  }

  const runAnalyze = async () => {
    if (!selection.description?.trim() && refs.length === 0) {
      onToast('请先输入一句话风格描述或上传 1–5 张参考图', 'warning')
      return
    }
    setAnalyzing(true)
    try {
      const result = await analyzeComicStyleApi({
        description: selection.description,
        referenceAssetIds: refs,
        textBackendId,
        textModel,
        visionBackendId,
        visionModel,
      })
      if (!styleName.trim()) setStyleName(result.name)
      onChange({
        ...selection,
        mode: 'custom',
        description: result.description,
        colors: result.colors,
        lines: result.lines,
        characterProportion: result.characterProportion,
        forbidden: result.forbidden,
        positivePrompt: result.prompts.positive,
        negativePrompt: result.prompts.negative,
        characterNote: result.prompts.character,
        compositionNote: result.prompts.composition,
        copywritingNote: result.prompts.copywriting,
      })
      setShowPromptDetails(true)
      onToast(result.notice || 'AI 已生成可编辑的中英文风格规范，确认后可直接使用或保存', result.notice ? 'info' : 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '风格分析失败', 'warning')
    } finally {
      setAnalyzing(false)
    }
  }

  const saveToMyStyles = async () => {
    const name = styleName.trim() || selection.description?.trim().slice(0, 20) || ''
    if (!name) {
      onToast('请填写风格名称或风格描述', 'warning')
      return
    }
    setSaving(true)
    try {
      const payload = {
        schemaVersion: 1,
        name,
        description: selection.description?.trim() || name,
        category: '我的风格',
        colors: selection.colors,
        lines: selection.lines,
        characterProportion: selection.characterProportion,
        forbidden: selection.forbidden,
        referenceAssetIds: refs,
        prompts: {
          positive: selection.positivePrompt?.trim() || selection.description?.trim() || name,
          negative: selection.negativePrompt?.trim() || 'watermark, blurry, distorted anatomy, garbled text',
          character: selection.characterNote,
          composition: selection.compositionNote,
          copywriting: selection.copywritingNote,
        },
        defaults: {
          pageCount: 6,
          aspectRatio: '3:4',
          language: 'zh-CN',
          dialogue: true,
          characterConsistency: true,
        },
      }
      const saved = editingStyle
        ? await updateComicStyle(editingStyle.id, payload)
        : await createComicStyle(payload)
      onSavedStyle(saved)
      onToast(editingStyle ? `已更新风格「${saved.name}」` : `已保存到「我的风格」：${saved.name}`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '保存风格失败', 'warning')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {editingStyle && (
        <div className="pa-comic__alert">
          <span>正在编辑我的风格：<strong>{editingStyle.name}</strong></span>
          <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={onCancelEdit}>取消编辑</button>
        </div>
      )}

      <label className="pa-comic__field">
        <span>一句话描述目标画风（无需保存也可直接用于本次生成，支持粘贴现成 Prompt 或参考图）</span>
        <textarea
          className="pa-comic__input"
          rows={3}
          value={selection.description ?? ''}
          onChange={(e) => onChange({ ...selection, mode: 'custom', description: e.target.value })}
          onPaste={(e) => {
            const pasted = extractImageFilesFromClipboard(e.clipboardData)
            if (pasted.length > 0) {
              e.preventDefault()
              void uploadRefs(pasted)
            }
          }}
          placeholder="例如：奶油色纸纹、暖粉低饱和手绘水彩、圆润 Q 版比例、柔和棕色勾线，或直接粘贴现成英文 Prompt"
        />
      </label>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          style={{ display: 'none' }}
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? [])
            e.target.value = ''
            void uploadRefs(picked)
          }}
        />
        <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => fileRef.current?.click()}>
          <UploadSimple size={14} aria-hidden="true" />上传画风参考图 ({refs.length}/5)
        </button>
        <button type="button" className="pa-comic__btn pa-comic__btn--sm" disabled={analyzing} onClick={() => void runAnalyze()}>
          <Sparkle size={14} aria-hidden="true" />{analyzing ? 'AI 分析中…' : 'AI 优化画风与提示词'}
        </button>
        <button
          type="button"
          className="pa-comic__btn pa-comic__btn--sm"
          onClick={() => setShowPromptDetails((v) => !v)}
        >
          {showPromptDetails ? '收起详细字段' : '展开提示词 / 配色细节'}
        </button>
      </div>

      {refs.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {refs.map((id) => (
            <div key={id} style={{ position: 'relative', width: 58, height: 58 }}>
              <img className="pa-comic__block-thumb" src={assetUrl(id)} alt="画风参考图" />
              <button
                type="button"
                aria-label="删除参考图"
                style={{
                  position: 'absolute', top: -6, right: -6, width: 20, height: 20, borderRadius: 999,
                  border: '1px solid var(--pa-border)', background: 'var(--pa-bg)', color: 'var(--pa-danger)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0,
                }}
                onClick={() => onChange({ ...selection, referenceAssetIds: refs.filter((x) => x !== id) })}
              >
                <Trash size={11} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}

      {showPromptDetails && (
        <div className="pa-comic__field-grid">
          <label className="pa-comic__field">
            <span>风格名称（保存时必填）</span>
            <input
              type="text"
              className="pa-comic__input"
              value={styleName}
              onChange={(e) => setStyleName(e.target.value)}
              placeholder="例如：我的暖粉日记风"
            />
          </label>
          <label className="pa-comic__field">
            <span>配色与线条</span>
            <input
              type="text"
              className="pa-comic__input"
              value={selection.colors ?? ''}
              onChange={(e) => onChange({ ...selection, colors: e.target.value })}
              placeholder="例如：奶油白、暖粉、浅棕圆润线条"
            />
          </label>
          <label className="pa-comic__field pa-comic__field--full">
            <span>英文正向绘画提示词（Positive Prompt）</span>
            <textarea
              className="pa-comic__input"
              rows={2}
              value={selection.positivePrompt ?? ''}
              onChange={(e) => onChange({ ...selection, positivePrompt: e.target.value })}
              placeholder="cute chibi, hand drawn illustration, warm pastel pink..."
            />
          </label>
          <label className="pa-comic__field pa-comic__field--full">
            <span>负向提示词（Negative Prompt）</span>
            <input
              type="text"
              className="pa-comic__input"
              value={selection.negativePrompt ?? ''}
              onChange={(e) => onChange({ ...selection, negativePrompt: e.target.value })}
              placeholder="watermark, blurry, distorted anatomy, garbled text"
            />
          </label>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <input
          type="text"
          className="pa-comic__input"
          style={{ flex: '1 1 140px' }}
          value={styleName}
          onChange={(e) => setStyleName(e.target.value)}
          placeholder="保存名称（留空自动取描述前字）"
        />
        <button type="button" className="pa-comic__btn pa-comic__btn--sm" disabled={saving} onClick={() => void saveToMyStyles()}>
          <FloppyDisk size={14} aria-hidden="true" />
          {saving ? '保存中…' : editingStyle ? '保存修改' : '存入我的风格'}
        </button>
      </div>
    </div>
  )
}
