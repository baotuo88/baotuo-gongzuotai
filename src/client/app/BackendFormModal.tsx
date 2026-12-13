import { Eye, EyeSlash, FloppyDisk, Lightning, ListMagnifyingGlass, X } from '@phosphor-icons/react'
import { FormEvent, useState } from 'react'
import { createBackend, fetchBackendModels, testBackend, updateBackend, type BackendKind, type TtsLanguageScope, type TtsProtocol } from './hostClient'
import { buildBackendPayload, buildTestInput, isPoolBaseUrl, type BackendForm, type Toast } from './backendMeta'
import { ModelSuggestions } from './ModelSuggestions'

/**
 * 新增 / 编辑后端的弹窗表单。自身持有表单状态与校验、连接测试、模型拉取逻辑，
 * 保存成功后通过 onSaved 通知父级刷新列表。
 */
export function BackendFormModal({ initial, editingId, onClose, onSaved, onToast }: {
  initial: BackendForm
  editingId: string | null
  onClose: () => void
  onSaved: () => Promise<void>
  onToast: Toast
}) {
  const [editing, setEditing] = useState<BackendForm>(initial)
  const [saving, setSaving] = useState(false)
  const [showApiKey, setShowApiKey] = useState(false)
  const [testingForm, setTestingForm] = useState(false)
  const [formTestResult, setFormTestResult] = useState<{ ok: boolean; message: string; latencyMs?: number } | null>(null)
  const [fetchingModels, setFetchingModels] = useState(false)
  const [modelFetchResult, setModelFetchResult] = useState<{ target: 'llm-image' | 'llm-text'; ok: boolean; message: string } | null>(null)
  const [modelOptions, setModelOptions] = useState<string[]>([])
  const [modelFilter, setModelFilter] = useState('')

  const handleFormTest = async () => {
    const input = buildTestInput(editing, editingId)
    if (!input) {
      setFormTestResult({ ok: false, message: '请先填写完整后再测试：图片 API 需要 Base URL；文字 API 需要 Provider/模型名 或 第三方 Base URL；ComfyUI 需要服务地址；语音 TTS 需要请求地址。' })
      return
    }
    if (editing.kind === 'llm-image' && !editingId && !editing.apiKey.trim()) {
      setFormTestResult({ ok: false, message: '请先填写 API Key（部分网关无 Key 会直接拒绝访问）。' })
      return
    }
    setTestingForm(true)
    setFormTestResult(null)
    try {
      const result = await testBackend(input)
      if (!result.ok && isPoolBaseUrl(editing.baseUrl)) {
        setFormTestResult({ ...result, message: `${result.message}（号池可能未启动或 Key 无效，请先在 ChatGPT2API 插件中确认）` })
      } else {
        setFormTestResult(result)
      }
    } catch (cause) {
      setFormTestResult({ ok: false, message: cause instanceof Error ? cause.message : '测试失败，本地服务未连接' })
    } finally {
      setTestingForm(false)
    }
  }

  const handleFetchModels = async (target: 'llm-image' | 'llm-text') => {
    setFetchingModels(true)
    setModelFetchResult(null)
    setModelOptions([])
    setModelFilter('')
    try {
      if (target === 'llm-image') {
        const baseUrl = editing.baseUrl.trim().replace(/\/+$/, '')
        if (!baseUrl) {
          onToast('请先填写 Base URL，才能拉取模型列表', 'warning')
          return
        }
        const result = await fetchBackendModels({ kind: 'llm-image', baseUrl, apiKey: editing.apiKey.trim() || undefined, backendId: editingId ?? undefined })
        if (result.ok) setModelOptions(result.models)
        const message = result.message ?? (result.ok ? `已找到 ${result.models.length} 个模型` : '拉取失败')
        setModelFetchResult({ target, ok: result.ok, message })
        if (!result.ok) onToast(message, 'warning')
      } else {
        const baseUrl = editing.textBaseUrl.trim().replace(/\/+$/, '')
        if (baseUrl) {
          const result = await fetchBackendModels({ kind: 'llm-text', baseUrl, apiKey: editing.textApiKey.trim() || undefined, backendId: editingId ?? undefined })
          if (result.ok) setModelOptions(result.models)
          const message = result.message ?? (result.ok ? `已找到 ${result.models.length} 个模型` : '拉取失败')
          setModelFetchResult({ target, ok: result.ok, message })
          if (!result.ok) onToast(message, 'warning')
        } else {
          const provider = editing.provider.trim()
          if (!provider) {
            onToast('请先填写 Provider（或第三方 Base URL），才能拉取模型列表', 'warning')
            return
          }
          const result = await fetchBackendModels({ kind: 'llm-text', provider })
          if (result.ok) setModelOptions(result.models)
          const message = result.message ?? (result.ok ? `已找到 ${result.models.length} 个模型` : '拉取失败')
          setModelFetchResult({ target, ok: result.ok, message })
          if (!result.ok) onToast(message, 'warning')
        }
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '拉取失败'
      setModelFetchResult({ target, ok: false, message })
      onToast(message, 'warning')
    } finally {
      setFetchingModels(false)
    }
  }

  const filteredModelOptions = modelFilter.trim()
    ? modelOptions.filter((m) => m.toLowerCase().includes(modelFilter.trim().toLowerCase()))
    : modelOptions

  const toggleModel = (target: 'llm-image' | 'llm-text', model: string) => {
    const list = target === 'llm-image' ? editing.llmModels : editing.textModels
    const has = list.includes(model)
    const next = has ? list.filter((m) => m !== model) : [...list, model]
    if (target === 'llm-image') {
      setEditing({ ...editing, llmModels: next, model: editing.model.trim() || model })
    } else {
      setEditing({ ...editing, textModels: next, textModel: editing.textModel.trim() || model })
    }
  }

  const selectAllModels = (target: 'llm-image' | 'llm-text') => {
    const candidates = filteredModelOptions
    if (candidates.length === 0) return
    const existing = target === 'llm-image' ? editing.llmModels : editing.textModels
    const merged = Array.from(new Set([...existing, ...candidates]))
    const firstModel = merged[0] ?? ''
    if (target === 'llm-image') {
      setEditing({ ...editing, llmModels: merged, model: editing.model.trim() || firstModel })
    } else {
      setEditing({ ...editing, textModels: merged, textModel: editing.textModel.trim() || firstModel })
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (!editing.name.trim()) {
      onToast('请填写后端名称', 'warning')
      return
    }
    const kind = editing.kind
    if (kind === 'llm-image') {
      if (!editing.baseUrl.trim() || !editing.model.trim()) {
        onToast('请填写图片 API 的 Base URL 与模型名', 'warning')
        return
      }
      // On edit the apiKey arrives blank (host redacts it); only require it when
      // creating a brand-new backend. The host keeps the real key and re-fills it.
      if (!editingId && !editing.apiKey.trim()) {
        onToast('请填写图片 API 的 API Key', 'warning')
        return
      }
    } else if (kind === 'llm-text') {
      const hasDirect = editing.textBaseUrl.trim()
      if (hasDirect) {
        if (!editing.textModel.trim()) {
          onToast('请填写文字 API 的模型名', 'warning')
          return
        }
      } else if (!editing.provider.trim() || !editing.textModel.trim()) {
        onToast('请填写文字 API 的 Provider 与模型名（或改用第三方 Base URL）', 'warning')
        return
      }
    } else if (kind === 'tts') {
      if (!editing.ttsBaseUrl.trim()) {
        onToast('请填写语音 TTS 的请求地址（Base URL）', 'warning')
        return
      }
      if (editing.ttsProtocol === 'openai' && !editing.ttsModel.trim()) {
        onToast('OpenAI 兼容语音请填写模型名（如 tts-1）', 'warning')
        return
      }
      if (editing.ttsProtocol === 'custom-http' && editing.ttsBodyTemplate.trim()) {
        try {
          JSON.parse(editing.ttsBodyTemplate.trim())
        } catch {
          onToast('自定义 TTS 请求体模板不是合法 JSON，请检查括号与引号', 'warning')
          return
        }
      }
    } else {
      if (!editing.server.trim()) {
        onToast('请填写 ComfyUI 服务地址', 'warning')
        return
      }
      // Model fields are optional: when left blank, generation falls back to
      // the recommended Qwen-Image-Edit defaults (mirrored in the placeholders).
    }

    setSaving(true)
    try {
      const payload = buildBackendPayload(editing)
      if (editingId) {
        await updateBackend(editingId, payload)
        onToast('后端已更新', 'success')
      } else {
        await createBackend(payload)
        onToast('后端已新增', 'success')
      }
      onClose()
      await onSaved()
    } catch {
      onToast('保存失败，本地服务未连接', 'warning')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="pa-modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <form className="pa-modal pa-backend-form" onSubmit={handleSubmit} onClick={(e) => e.stopPropagation()}>
        <div className="pa-modal__head">
          <h3>{editingId ? '编辑后端' : '新增后端'}</h3>
          <button type="button" className="pa-icon-button" onClick={onClose}><X aria-hidden="true" size={18} /></button>
        </div>

        <div className="pa-modal__body">
          <label className="pa-field pa-field--full">
            <span>名称 <b aria-hidden="true">*</b></span>
            <input type="text" placeholder="例如：本机 ComfyUI / GPT 图片" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          </label>

          <label className="pa-field pa-field--full">
            <span>类型</span>
            <select value={editing.kind} onChange={(e) => setEditing({ ...editing, kind: e.target.value as BackendKind })}>
              <option value="llm-text">文字 API（OpenAI 兼容）</option>
              <option value="llm-image">图片 API（OpenAI 兼容）</option>
              <option value="comfyui">本机 ComfyUI</option>
              <option value="tts">语音 TTS（OpenAI 兼容 / 自定义 HTTP）</option>
            </select>
          </label>

          {editing.kind === 'llm-image' && (
            <>
              <label className="pa-field pa-field--full">
                <span>接口协议</span>
                <select value={editing.imageProtocol} onChange={(event) => setEditing({ ...editing, imageProtocol: event.target.value as BackendForm['imageProtocol'] })}>
                  <option value="openai">OpenAI 兼容同步图片接口</option>
                  <option value="muse2api">Muse2API 异步图片任务</option>
                </select>
              </label>
              <label className="pa-field pa-field--full">
                <span>Base URL <b aria-hidden="true">*</b></span>
                <input type="url" placeholder={editing.imageProtocol === 'muse2api' ? '填写 Muse2API 地址，例如 https://服务地址/v1' : 'https://api.example.com/v1'} value={editing.baseUrl} onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })} />
              </label>
              {editing.imageProtocol === 'muse2api' && <p className="pa-backend-form__pool-hint">Muse2API 图片使用异步任务轮询，模型可从下方「拉取支持的模型」读取。当前支持文生图；参考图编辑仍使用 OpenAI 编辑接口或本地 ComfyUI。提示词会发送到你配置的 Muse 服务端。</p>}
              {isPoolBaseUrl(editing.baseUrl) && (
                <div className="pa-backend-form__pool-hint">
                  这是 ChatGPT2API 号池的本地接口：请先在 ChatGPT2API 插件的「API 接入」页生成 API Key 并填入下方，且保持号池处于「运行中」。号池未启动时测试连接会失败。
                </div>
              )}
              <label className="pa-field pa-field--full">
                <span>API Key <b aria-hidden="true">*</b></span>
                <span className="pa-input-with-toggle">
                  <input type={showApiKey ? 'text' : 'password'} autoComplete="off" placeholder="sk-..." value={editing.apiKey} onChange={(e) => setEditing({ ...editing, apiKey: e.target.value })} />
                  <button type="button" className="pa-icon-button" title={showApiKey ? '隐藏' : '显示'} onClick={() => setShowApiKey((v) => !v)}>
                    {showApiKey ? <EyeSlash aria-hidden="true" size={17} /> : <Eye aria-hidden="true" size={17} />}
                  </button>
                </span>
              </label>
              <label className="pa-field pa-field--full">
                <span>模型 <b aria-hidden="true">*</b></span>
                <span className="pa-input-with-toggle">
                <input type="text" placeholder={editing.imageProtocol === 'muse2api' ? '从 Muse2API 的 /models 列表中选择模型' : 'gpt-image-2.5 或兼容模型名'} value={editing.model} onChange={(e) => setEditing({ ...editing, model: e.target.value })} />
                  <button type="button" className="pa-icon-button" title="拉取支持的模型" disabled={fetchingModels} onClick={() => handleFetchModels('llm-image')}>
                    <ListMagnifyingGlass aria-hidden="true" size={17} />
                  </button>
                </span>
                <ModelSuggestions
                  options={filteredModelOptions}
                  filter={modelFilter}
                  onFilterChange={setModelFilter}
                  selected={editing.llmModels}
                  onToggle={(m) => toggleModel('llm-image', m)}
                  onPickPrimary={(m) => setEditing({ ...editing, model: m })}
                  onSelectAll={() => selectAllModels('llm-image')}
                  loading={fetchingModels}
                  feedback={modelFetchResult?.target === 'llm-image' ? modelFetchResult : null}
                />
              </label>
            </>
          )}

          {editing.kind === 'llm-text' && (
            <>
              <div className="pa-imagegen-settings__divider">服务端直连模型 API</div>
              <label className="pa-field pa-field--full">
                <span>兼容 Provider 标识（可选）</span>
                <input type="text" placeholder="可留空；通常只需填写 Base URL、API Key 和模型名" value={editing.provider} onChange={(e) => setEditing({ ...editing, provider: e.target.value })} />
              </label>
              <label className="pa-field pa-field--full">
                <span>Base URL</span>
                <input type="url" placeholder="https://api.example.com/v1（OpenAI 兼容 /chat/completions）" value={editing.textBaseUrl} onChange={(e) => setEditing({ ...editing, textBaseUrl: e.target.value })} />
              </label>
              <p className="pa-backend-form__pool-hint">Muse2API 对话可作为 OpenAI 兼容文字后端配置：填写其 API Base URL、Key 和 /models 返回的模型。文章素材与提示词会发送到该服务；视频仍由本地渲染链路处理。</p>
              <label className="pa-field pa-field--full">
                <span>API Key</span>
                <span className="pa-input-with-toggle">
                  <input type={showApiKey ? 'text' : 'password'} autoComplete="off" placeholder="sk-..." value={editing.textApiKey} onChange={(e) => setEditing({ ...editing, textApiKey: e.target.value })} />
                  <button type="button" className="pa-icon-button" title={showApiKey ? '隐藏' : '显示'} onClick={() => setShowApiKey((v) => !v)}>
                    {showApiKey ? <EyeSlash aria-hidden="true" size={17} /> : <Eye aria-hidden="true" size={17} />}
                  </button>
                </span>
              </label>
              <label className="pa-field pa-field--full">
                <span>模型名 <b aria-hidden="true">*</b></span>
                <span className="pa-input-with-toggle">
                  <input type="text" placeholder="例如 deepseek-chat / gpt-4o-mini" value={editing.textModel} onChange={(e) => setEditing({ ...editing, textModel: e.target.value })} />
                  <button type="button" className="pa-icon-button" title="拉取支持的模型" disabled={fetchingModels} onClick={() => handleFetchModels('llm-text')}>
                    <ListMagnifyingGlass aria-hidden="true" size={17} />
                  </button>
                </span>
                <ModelSuggestions
                  options={filteredModelOptions}
                  filter={modelFilter}
                  onFilterChange={setModelFilter}
                  selected={editing.textModels}
                  onToggle={(m) => toggleModel('llm-text', m)}
                  onPickPrimary={(m) => setEditing({ ...editing, textModel: m })}
                  onSelectAll={() => selectAllModels('llm-text')}
                  loading={fetchingModels}
                  feedback={modelFetchResult?.target === 'llm-text' ? modelFetchResult : null}
                />
              </label>
            </>
          )}

          {editing.kind === 'comfyui' && (
            <>
              <label className="pa-field pa-field--full">
                <span>服务地址 <b aria-hidden="true">*</b></span>
                <input type="url" placeholder="http://127.0.0.1:8188" value={editing.server} onChange={(e) => setEditing({ ...editing, server: e.target.value })} />
              </label>
              <div className="pa-imagegen-settings__divider">分离式模型（推荐，如 Qwen-Image-Edit）</div>
              <label className="pa-field pa-field--full">
                <span>UNet（扩散模型，留空用推荐）</span>
                <input type="text" placeholder="qwen_image_edit_2511_int8_convrot.safetensors" value={editing.unet} onChange={(e) => setEditing({ ...editing, unet: e.target.value })} />
              </label>
              <label className="pa-field pa-field--full">
                <span>CLIP（文本编码器，留空用推荐）</span>
                <input type="text" placeholder="qwen_2.5_vl_7b_fp8_scaled.safetensors" value={editing.clip} onChange={(e) => setEditing({ ...editing, clip: e.target.value })} />
              </label>
              <label className="pa-field pa-field--full">
                <span>VAE（留空用推荐）</span>
                <input type="text" placeholder="qwen_image_vae.safetensors" value={editing.vae} onChange={(e) => setEditing({ ...editing, vae: e.target.value })} />
              </label>
              <div className="pa-imagegen-settings__divider">或单文件模型</div>
              <label className="pa-field pa-field--full">
                <span>Checkpoint（单文件，可选）</span>
                <input type="text" placeholder="sd.safetensors" value={editing.checkpoint} onChange={(e) => setEditing({ ...editing, checkpoint: e.target.value })} />
              </label>
            </>
          )}

          {editing.kind === 'tts' && (
            <>
              <label className="pa-field pa-field--full">
                <span>接口模式</span>
                <select value={editing.ttsProtocol} onChange={(e) => setEditing({ ...editing, ttsProtocol: e.target.value as TtsProtocol })}>
                  <option value="openai">OpenAI 兼容（POST {`{Base URL}`}/audio/speech）</option>
                  <option value="custom-http">自定义 HTTP JSON（如本机 AI 智能配音 / VoxCPM2 / 自建服务）</option>
                </select>
              </label>
              <label className="pa-field pa-field--full">
                <span>{editing.ttsProtocol === 'openai' ? 'Base URL' : '合成接口地址（POST）'} <b aria-hidden="true">*</b></span>
                <input
                  type="url"
                  placeholder={editing.ttsProtocol === 'openai' ? 'https://api.openai.com/v1' : 'http://127.0.0.1:8000/api/generate'}
                  value={editing.ttsBaseUrl}
                  onChange={(e) => setEditing({ ...editing, ttsBaseUrl: e.target.value })}
                />
              </label>
              <label className="pa-field pa-field--full">
                <span>API Key（本机免鉴权可留空；编辑时留空保留原密钥）</span>
                <span className="pa-input-with-toggle">
                  <input type={showApiKey ? 'text' : 'password'} autoComplete="off" placeholder="可选，如 sk-..." value={editing.ttsApiKey} onChange={(e) => setEditing({ ...editing, ttsApiKey: e.target.value })} />
                  <button type="button" className="pa-icon-button" title={showApiKey ? '隐藏' : '显示'} onClick={() => setShowApiKey((v) => !v)}>
                    {showApiKey ? <EyeSlash aria-hidden="true" size={17} /> : <Eye aria-hidden="true" size={17} />}
                  </button>
                </span>
              </label>
              <label className="pa-field pa-field--full">
                <span>模型名{editing.ttsProtocol === 'openai' ? <b aria-hidden="true"> *</b> : '（可选）'}</span>
                <input
                  type="text"
                  placeholder={editing.ttsProtocol === 'openai' ? '例如 tts-1 / gpt-4o-mini-tts / grok-tts' : '服务端固定加载时留空即可'}
                  value={editing.ttsModel}
                  onChange={(e) => setEditing({ ...editing, ttsModel: e.target.value })}
                />
              </label>
              <label className="pa-field pa-field--full">
                <span>适用语言</span>
                <select value={editing.ttsLanguage} onChange={(e) => setEditing({ ...editing, ttsLanguage: e.target.value as TtsLanguageScope })}>
                  <option value="zh-CN">简体中文（zh-CN）</option>
                  <option value="en-US">英文（en-US）</option>
                  <option value="both">中英双语通用（zh-CN + en-US）</option>
                </select>
              </label>
              <label className="pa-field pa-field--full">
                <span>音色 ID 列表（逗号分隔{editing.ttsProtocol === 'custom-http' ? '；填了音色接口可留空' : ''}）</span>
                <input
                  type="text"
                  placeholder={editing.ttsProtocol === 'openai' ? 'alloy, nova, shimmer' : '例如 voice-1, voice-2'}
                  value={editing.ttsVoices}
                  onChange={(e) => setEditing({ ...editing, ttsVoices: e.target.value })}
                />
              </label>
              {editing.ttsProtocol === 'custom-http' && (
                <>
                  <label className="pa-field pa-field--full">
                    <span>音色列表接口 URL（可选，GET 返回 JSON 数组）</span>
                    <input
                      type="url"
                      placeholder="http://127.0.0.1:8000/api/voices"
                      value={editing.ttsVoicesUrl}
                      onChange={(e) => setEditing({ ...editing, ttsVoicesUrl: e.target.value })}
                    />
                  </label>
                  <label className="pa-field pa-field--full">
                    <span>请求体 JSON 模板（支持 {`{{text}} {{voice}} {{model}} {{rate}} {{language}}`}）</span>
                    <textarea
                      rows={3}
                      placeholder='{"text":"{{text}}","voice_id":"{{voice}}","cfg_value":2.0,"inference_timesteps":10}'
                      value={editing.ttsBodyTemplate}
                      onChange={(e) => setEditing({ ...editing, ttsBodyTemplate: e.target.value })}
                    />
                  </label>
                </>
              )}
              <div className="pa-backend-form__pool-hint">
                127.0.0.1 / localhost 自动识别为本机离线语音；公网地址在童话书朗读时仍会要求确认远程授权。
              </div>
            </>
          )}

          <div className="pa-backend-form__test">
            <button
              type="button"
              className="pa-secondary-button"
              disabled={testingForm}
              onClick={handleFormTest}
            >
              <Lightning aria-hidden="true" size={16} /> {testingForm ? '测试中…' : '测试连接'}
            </button>
            {formTestResult && (
              <div className="pa-backend-test-result" data-ok={formTestResult.ok}>
                <span>{formTestResult.ok ? '✓' : '✕'}</span>
                <span>
                  {formTestResult.message}
                  {formTestResult.latencyMs !== undefined ? `（${formTestResult.latencyMs}ms）` : ''}
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="pa-modal__footer">
          <button type="submit" className="pa-primary-button" disabled={saving}><FloppyDisk aria-hidden="true" size={17} /> {saving ? '保存中…' : '保存'}</button>
          <button type="button" className="pa-secondary-button" onClick={onClose}>取消</button>
        </div>
      </form>
    </div>
  )
}
