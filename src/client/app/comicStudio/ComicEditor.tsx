import { ArrowClockwise, ClockCounterClockwise, Plus, Sparkle, Trash, X } from '@phosphor-icons/react'
import { useState } from 'react'
import { assetUrl, composeComicPanel, patchComicProject, regenerateComic } from '../hostClient'
import type {
  ComicCharacter,
  ComicDialogue,
  ComicPanelRecord,
  ComicProjectRecord,
  ComicTextPlacement,
  ComicToast,
} from './types'

const PLACEMENT_OPTIONS: Array<{ value: ComicTextPlacement; label: string }> = [
  { value: 'bottom', label: '图下旁白（推荐，不遮脸）' },
  { value: 'bubble', label: '对话气泡 + 底部细条' },
  { value: 'top', label: '顶部奶油标题条' },
  { value: 'none', label: '不添加文字（保留纯无字原图）' },
]

export function ComicEditor({
  project,
  panel,
  onClose,
  onUpdated,
  onToast,
}: {
  project: ComicProjectRecord
  panel: ComicPanelRecord
  onClose: () => void
  onUpdated: (project: ComicProjectRecord) => void
  onToast: ComicToast
}) {
  const [caption, setCaption] = useState(panel.caption)
  const [dialogues, setDialogues] = useState<ComicDialogue[]>(panel.dialogues)
  const [placement, setPlacement] = useState<ComicTextPlacement>(panel.textPlacement)
  const [imagePrompt, setImagePrompt] = useState(panel.imagePrompt)
  const [seedText, setSeedText] = useState(panel.seed != null ? String(panel.seed) : '')
  const [showRaw, setShowRaw] = useState(false)
  const [busy, setBusy] = useState<'compose' | 'regen' | 'restore' | null>(null)

  const characters: ComicCharacter[] = project.storyboard?.characters ?? []
  const displayAssetId = showRaw
    ? (panel.rawAssetId ?? panel.composedAssetId)
    : (panel.composedAssetId ?? panel.rawAssetId)

  const handleRecompose = async () => {
    setBusy('compose')
    try {
      const res = await composeComicPanel({
        projectId: project.id,
        panelIndex: panel.panelIndex,
        caption,
        dialogues: dialogues.filter((d) => d.text.trim()),
        placement,
      })
      const nextPanels = project.panels.map((p) => (p.panelIndex === panel.panelIndex ? res.panel : p))
      onUpdated({ ...project, panels: nextPanels })
      onToast(res.warning || '中文排版已更新（未重新消耗生图额度）', res.warning ? 'info' : 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '重新排版失败', 'warning')
    } finally {
      setBusy(null)
    }
  }

  const handleRegenerate = async () => {
    setBusy('regen')
    try {
      const seed = seedText.trim() && Number.isFinite(Number(seedText)) ? Math.trunc(Number(seedText)) : undefined
      const res = await regenerateComic({
        projectId: project.id,
        scope: 'panel',
        panelIndex: panel.panelIndex,
        seed,
        promptOverride: imagePrompt.trim() !== panel.imagePrompt ? imagePrompt.trim() : undefined,
      })
      onUpdated(res.project)
      onToast(`已提交第 ${panel.panelIndex} 张重绘（原图已保留在版本历史中，失败不会丢失）`, 'success')
      onClose()
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '重绘提交失败', 'warning')
    } finally {
      setBusy(null)
    }
  }

  const handleRestoreVersion = async (version: number) => {
    setBusy('restore')
    try {
      const updated = await patchComicProject({
        id: project.id,
        version: project.version,
        restorePanel: { panelIndex: panel.panelIndex, version },
      })
      onUpdated(updated)
      onToast(`已恢复到 v${version} 版本`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '恢复版本失败', 'warning')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="pa-comic__modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="pa-comic__modal" role="dialog" aria-modal="true" aria-labelledby="pa-comic-panel-editor-title">
        <div className="pa-comic__modal-head">
          <h3 id="pa-comic-panel-editor-title">编辑第 {panel.panelIndex} 张分镜 · {panel.scene || '漫画画面'}</h3>
          <button type="button" className="pa-comic__btn pa-comic__btn--sm" aria-label="关闭" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="pa-comic__modal-body">
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(200px, 260px) minmax(0, 1fr)', gap: 16 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {displayAssetId ? (
                <img
                  src={assetUrl(displayAssetId)}
                  alt={`第 ${panel.panelIndex} 张预览`}
                  style={{ width: '100%', borderRadius: 10, border: '1px solid var(--pa-border)', display: 'block' }}
                />
              ) : (
                <div className="pa-comic__empty" style={{ border: '1px dashed var(--pa-border)', borderRadius: 10 }}>
                  尚未生成图片
                </div>
              )}
              {panel.rawAssetId && panel.composedAssetId && (
                <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => setShowRaw((v) => !v)}>
                  {showRaw ? '查看中文排版成品' : '查看无字原始底图'}
                </button>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <label className="pa-comic__field">
                <span>中文排版样式（修改对白无需重新生图）</span>
                <select
                  className="pa-comic__select"
                  value={placement}
                  onChange={(e) => setPlacement(e.target.value as ComicTextPlacement)}
                >
                  {PLACEMENT_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </label>

              <label className="pa-comic__field">
                <span>中文旁白（Caption）</span>
                <textarea
                  className="pa-comic__input"
                  rows={2}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="留空则不显示旁白"
                />
              </label>

              <div className="pa-comic__field">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span>角色对白（Dialogues）</span>
                  <button
                    type="button"
                    className="pa-comic__btn pa-comic__btn--sm"
                    onClick={() => setDialogues([...dialogues, { speakerId: characters[0]?.id ?? '', text: '' }])}
                  >
                    <Plus size={12} aria-hidden="true" />添加对白
                  </button>
                </div>
                {dialogues.map((d, idx) => (
                  <div key={idx} style={{ display: 'grid', gridTemplateColumns: '110px minmax(0,1fr) auto', gap: 6 }}>
                    <select
                      className="pa-comic__select"
                      value={d.speakerId}
                      onChange={(e) => setDialogues(dialogues.map((item, i) => (i === idx ? { ...item, speakerId: e.target.value } : item)))}
                    >
                      <option value="">不标注角色</option>
                      {characters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                    <input
                      type="text"
                      className="pa-comic__input"
                      value={d.text}
                      onChange={(e) => setDialogues(dialogues.map((item, i) => (i === idx ? { ...item, text: e.target.value } : item)))}
                      placeholder="简短中文台词"
                    />
                    <button
                      type="button"
                      className="pa-comic__btn pa-comic__btn--sm pa-comic__btn--danger"
                      aria-label="删除对白"
                      onClick={() => setDialogues(dialogues.filter((_, i) => i !== idx))}
                    >
                      <Trash size={13} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>

              <button
                type="button"
                className="pa-comic__btn pa-comic__btn--primary"
                disabled={busy !== null}
                onClick={() => void handleRecompose()}
              >
                <Sparkle size={15} aria-hidden="true" />
                {busy === 'compose' ? '正在重新排版…' : '仅更新中文排版（不重绘图片）'}
              </button>
            </div>
          </div>

          <section style={{ borderTop: '1px solid var(--pa-border-soft)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <strong style={{ fontSize: 13, color: 'var(--pa-gold-light)' }}>画面提示词与单张重绘</strong>
            <label className="pa-comic__field">
              <span>英文画面提示词（修改后点击下方重绘生效）</span>
              <textarea className="pa-comic__input" rows={2} value={imagePrompt} onChange={(e) => setImagePrompt(e.target.value)} />
            </label>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <label className="pa-comic__field" style={{ flex: '0 0 180px' }}>
                <span>Seed（留空随机）</span>
                <input type="text" className="pa-comic__input" value={seedText} onChange={(e) => setSeedText(e.target.value)} placeholder="留空随机" />
              </label>
              <button
                type="button"
                className="pa-comic__btn"
                style={{ marginTop: 18 }}
                disabled={busy !== null}
                onClick={() => void handleRegenerate()}
              >
                <ArrowClockwise size={15} aria-hidden="true" />
                {busy === 'regen' ? '提交中…' : '重绘这一张（保留旧版本）'}
              </button>
            </div>
          </section>

          {panel.history.length > 0 && (
            <section style={{ borderTop: '1px solid var(--pa-border-soft)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong style={{ fontSize: 13, color: 'var(--pa-gold-light)', display: 'flex', alignItems: 'center', gap: 6 }}>
                <ClockCounterClockwise size={15} aria-hidden="true" />历史版本（{panel.history.length}）
              </strong>
              <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 4 }}>
                {panel.history.map((h) => {
                  const id = h.composedAssetId ?? h.rawAssetId
                  return (
                    <div key={`${h.version}-${h.createdAt}`} style={{ width: 92, flex: '0 0 92px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                      {id && <img src={assetUrl(id)} alt={`历史版本 v${h.version}`} style={{ width: '100%', aspectRatio: '3/4', objectFit: 'cover', borderRadius: 8, border: '1px solid var(--pa-border)' }} />}
                      <button
                        type="button"
                        className="pa-comic__btn pa-comic__btn--sm"
                        disabled={busy !== null}
                        onClick={() => void handleRestoreVersion(h.version)}
                      >
                        恢复 v{h.version}
                      </button>
                    </div>
                  )
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
