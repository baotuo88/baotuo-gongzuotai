import type { StorybookSettings } from '../../../shared/storybook/types'
import { storybookAgeBands, storybookPageCounts, storybookStyles, storybookThemes } from '../../../shared/storybook/presets'
import { GroupedModelPicker, backendToGroup, decodePick, encodePick } from '../GroupedModelPicker'
import type { Backend } from '../hostClient'
import { StorybookThemeArt } from './StorybookThemeArt'

export function StorybookSetup({ settings, onChange, backends, disabled, lockCharacterFields = false, onOpenSettings, compactAdvanced = false }: {
  settings: StorybookSettings; onChange: (settings: StorybookSettings) => void
  backends: Backend[]; disabled?: boolean; lockCharacterFields?: boolean; onOpenSettings: () => void; compactAdvanced?: boolean
}) {
  const change = <K extends keyof StorybookSettings>(key: K, value: StorybookSettings[K]) => onChange({ ...settings, [key]: value })
  const textGroups = backends.filter(b => b.kind === 'llm-text').map(backendToGroup)
  const imageGroups = backends.filter(b => b.kind === 'llm-image' || b.kind === 'comfyui').map(backendToGroup)
  const modelsReady = Boolean(
    settings.textBackendId && settings.imageBackendId
    && backends.some(b => b.id === settings.textBackendId)
    && backends.some(b => b.id === settings.imageBackendId),
  )
  const textBackend = backends.find(b => b.id === settings.textBackendId)
  const imageBackend = backends.find(b => b.id === settings.imageBackendId)
  const textBackendName = textBackend?.name
  const imageBackendName = imageBackend?.name
  const missingKeyWarning =
    (textBackend?.text?.baseUrl && textBackend.text.hasApiKey === false)
      ? `所选文字后端「${textBackend.name}」未填写 API Key，生成故事可能会报 401，请切换其他文字模型或去设置中心补填。`
      : (imageBackend?.llm?.baseUrl && imageBackend.llm.hasApiKey === false)
        ? `所选图片后端「${imageBackend.name}」未填写 API Key，生图可能会报 401，请切换本机 ComfyUI 或其他模型。`
        : ''

  const modelControls = (
    <div className="pa-sb-fields">
      <div role="group" aria-label="文字模型"><span>文字模型</span><GroupedModelPicker groups={textGroups} value={settings.textBackendId ? encodePick(settings.textBackendId, settings.textModel) : ''} disabled={disabled} placeholder="选择文字模型" emptyHint="尚未配置文字模型" onAdd={onOpenSettings} onChange={value => { const pick = decodePick(value); if (pick) onChange({ ...settings, textBackendId: pick.groupId, textModel: pick.model }) }} /></div>
      <div role="group" aria-label="图片模型"><span>图片模型</span><GroupedModelPicker groups={imageGroups} value={settings.imageBackendId ? encodePick(settings.imageBackendId, settings.imageModel) : ''} disabled={disabled} placeholder="选择图片模型" emptyHint="尚未配置图片模型" onAdd={onOpenSettings} onChange={value => { const pick = decodePick(value); if (pick) onChange({ ...settings, imageBackendId: pick.groupId, imageModel: pick.model }) }} /></div>
      {missingKeyWarning && <p className="pa-sb-warning" role="alert">{missingKeyWarning}</p>}
      {(!textGroups.length || !imageGroups.length || !modelsReady) && <p className="pa-sb-hint">模型未选择或配置已失效；不会自动换用其他供应商。</p>}
      <button type="button" className="pa-secondary-button" onClick={onOpenSettings}>管理模型配置</button>
      <label>人物一致性<select value={settings.consistency} onChange={e => change('consistency', e.target.value as StorybookSettings['consistency'])}><option value="reference">锁定角色参考图（推荐，画风人物统一）</option><option value="text-only">低一致性：仅文字描述，不发送参考图</option></select></label>
      {settings.consistency === 'text-only' && <p className="pa-sb-warning">已选择低一致性模式，人物外观可能变化；仍须确认角色。</p>}
      <label>图片单价（元，可留空）<input type="number" min="0" step="0.01" value={settings.imageUnitPrice ?? ''} onChange={e => change('imageUnitPrice', e.target.value === '' ? null : Number(e.target.value))} /></label>
      <p className="pa-sb-hint">自填估价，不是供应商报价；单图一任务，最多 2 并发。</p>
    </div>
  )

  return <fieldset className="pa-sb-fields" disabled={disabled}>
    <legend className="pa-visually-hidden">主角及故事设置</legend>
    <label>虚构昵称<input value={settings.protagonistName} maxLength={40} disabled={lockCharacterFields} onChange={e => change('protagonistName', e.target.value)} placeholder="不用真实姓名，例如：小星" /></label>
    <label>主角描述<textarea rows={3} value={settings.description} maxLength={2000} disabled={lockCharacterFields} onChange={e => change('description', e.target.value)} placeholder="发型、服装、性格与兴趣；不传照片也能直接生成" /></label>
    <div className="pa-sb-field-pair">
      <label>读者年龄<select value={settings.ageBand} disabled={lockCharacterFields} onChange={e => change('ageBand', e.target.value)}>{storybookAgeBands.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
      <label>正文页数<select value={settings.requestedPages} onChange={e => change('requestedPages', Number(e.target.value))}>{storybookPageCounts.map(n => <option key={n} value={n}>{n} 页 + 封面{n === 6 ? '（默认）' : ''}</option>)}</select></label>
    </div>
    <div role="group" aria-label="故事主题" className="pa-sb-theme-group">
      <span className="pa-sb-field-label">故事主题</span>
      <div className="pa-sb-theme-grid">
        {storybookThemes.map(x => {
          const active = settings.theme === x.id
          return (
            <button
              type="button"
              key={x.id}
              className="pa-sb-theme-card"
              aria-pressed={active}
              disabled={disabled}
              onClick={() => change('theme', x.id)}
            >
              <span className="pa-sb-theme-thumb">
                <StorybookThemeArt themeId={x.id} />
              </span>
              <span className="pa-sb-theme-meta">
                <strong>{x.label}</strong>
                <small>{x.description}</small>
              </span>
            </button>
          )
        })}
      </div>
    </div>
    {settings.theme === 'custom' && <label>自定义主题<textarea rows={3} value={settings.customTheme} maxLength={1000} onChange={e => change('customTheme', e.target.value)} /></label>}
    <label>插画画风<select value={settings.style} disabled={lockCharacterFields} onChange={e => change('style', e.target.value)}>{storybookStyles.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select></label>
    {compactAdvanced && modelsReady && !missingKeyWarning ? (
      <details className="pa-sb-subdetails">
        <summary>模型与高级参数（已自动选好：{textBackendName} / {imageBackendName}）</summary>
        {modelControls}
      </details>
    ) : modelControls}
  </fieldset>
}
