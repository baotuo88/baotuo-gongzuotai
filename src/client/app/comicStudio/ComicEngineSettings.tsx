import {
  CheckCircle,
  Cpu,
  PlugsConnected,
  Plus,
  Trash,
  UploadSimple,
  Users,
  WarningCircle,
  X,
} from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import {
  assetUrl,
  deleteComicCharacter,
  deleteComicWorkflow,
  getComicLocalEnv,
  getStoryDiffusionConfig,
  listComicCharacters,
  listComicWorkflows,
  saveComicCharacter,
  saveComicWorkflow,
  saveStoryDiffusionConfig,
  testComicEngine,
  uploadComicImage,
  type ComicLocalEnvInfo,
} from '../hostClient'
import type {
  ComicCharacterPreset,
  ComicEngineKind,
  ComicToast,
  ComicWorkflowRecord,
  StoryDiffusionConfig,
} from './types'

export function ComicEngineSettings({
  engine,
  onEngineChange,
  selectedWorkflowId,
  onWorkflowSelect,
  onOpenGlobalSettings,
  onClose,
  onToast,
}: {
  engine: ComicEngineKind
  onEngineChange: (next: ComicEngineKind) => void
  selectedWorkflowId: string | null
  onWorkflowSelect: (id: string | null) => void
  onOpenGlobalSettings: () => void
  onClose: () => void
  onToast: ComicToast
}) {
  const [tab, setTab] = useState<'workflows' | 'storydiffusion' | 'characters'>(
    engine === 'storydiffusion' ? 'storydiffusion' : 'workflows',
  )
  const [workflows, setWorkflows] = useState<ComicWorkflowRecord[]>([])
  const [characters, setCharacters] = useState<ComicCharacterPreset[]>([])
  const [sdConfig, setSdConfig] = useState<StoryDiffusionConfig>({
    endpoint: 'http://127.0.0.1:8196',
    hasToken: false,
    modelId: 'SG161222/RealVisXL_V4.0',
    mode: 'text-only',
    lowVram: true,
  })
  const [sdTokenInput, setSdTokenInput] = useState('')
  const [envInfo, setEnvInfo] = useState<ComicLocalEnvInfo | null>(null)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)

  // ComfyUI 工作流新建表单
  const [wfName, setWfName] = useState('')
  const [wfPurpose, setWfPurpose] = useState<ComicWorkflowRecord['purpose']>('textToImage')
  const [wfJson, setWfJson] = useState('')
  const [wfPosNode, setWfPosNode] = useState('6')
  const [wfPosInput, setWfPosInput] = useState('text')
  const [wfNegNode, setWfNegNode] = useState('7')
  const [wfNegInput, setWfNegInput] = useState('text')
  const [wfWidthNode, setWfWidthNode] = useState('5')
  const [wfSeedNode, setWfSeedNode] = useState('3')
  const [wfOutNode, setWfOutNode] = useState('9')

  // 固定角色新建表单
  const [charName, setCharName] = useState('')
  const [charDesc, setCharDesc] = useState('')
  const [charRefs, setCharRefs] = useState<string[]>([])
  const charFileRef = useRef<HTMLInputElement>(null)

  const reloadAll = async () => {
    try {
      const [wfs, chars, sd] = await Promise.all([
        listComicWorkflows(),
        listComicCharacters(),
        getStoryDiffusionConfig(),
      ])
      setWorkflows(wfs)
      setCharacters(chars)
      setSdConfig(sd)
    } catch {
      // ignore initial offline state
    }
  }

  useEffect(() => {
    void reloadAll()
  }, [])

  const runProbeEnv = async () => {
    try {
      const env = await getComicLocalEnv()
      setEnvInfo(env)
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '硬件检测失败', 'warning')
    }
  }

  const runEngineTest = async (targetEngine: ComicEngineKind, workflowId?: string) => {
    setTesting(true)
    setTestResult(null)
    try {
      const res = await testComicEngine({
        engine: targetEngine,
        workflowId,
        storyDiffusion: targetEngine === 'storydiffusion'
          ? { endpoint: sdConfig.endpoint, token: sdTokenInput || undefined }
          : undefined,
      })
      setTestResult({ ok: res.ok, message: res.message })
      if (res.ok && workflowId) await reloadAll()
    } catch (cause) {
      setTestResult({ ok: false, message: cause instanceof Error ? cause.message : '连接测试失败' })
    } finally {
      setTesting(false)
    }
  }

  const handleSaveWorkflow = async () => {
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(wfJson) as Record<string, unknown>
    } catch {
      onToast('请粘贴合法的 ComfyUI API Format JSON', 'warning')
      return
    }
    try {
      const saved = await saveComicWorkflow({
        name: wfName.trim() || '自定义 ComfyUI 工作流',
        purpose: wfPurpose,
        workflow: parsed,
        capabilities: [wfPurpose],
        enabled: true,
        mapping: {
          schemaVersion: 1,
          inputs: {
            positivePrompt: { nodeId: wfPosNode.trim(), input: wfPosInput.trim() || 'text' },
            ...(wfNegNode.trim() ? { negativePrompt: { nodeId: wfNegNode.trim(), input: wfNegInput.trim() || 'text' } } : {}),
            ...(wfWidthNode.trim() ? { width: { nodeId: wfWidthNode.trim(), input: 'width' }, height: { nodeId: wfWidthNode.trim(), input: 'height' } } : {}),
            ...(wfSeedNode.trim() ? { seed: { nodeId: wfSeedNode.trim(), input: 'seed' } } : {}),
          },
          outputNodeIds: wfOutNode.split(',').map((s) => s.trim()).filter(Boolean),
        },
      })
      setWfName('')
      setWfJson('')
      await reloadAll()
      onWorkflowSelect(saved.id)
      onToast(`已保存工作流「${saved.name}」，建议点击「核验节点」确认本机节点齐全`, 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '保存工作流失败', 'warning')
    }
  }

  const handleSaveSd = async () => {
    try {
      const saved = await saveStoryDiffusionConfig({
        ...sdConfig,
        ...(sdTokenInput.trim() ? { token: sdTokenInput.trim() } : {}),
      })
      setSdConfig(saved)
      setSdTokenInput('')
      onToast('StoryDiffusion 配置已保存（Token 仅存储在本地 Host）', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '保存失败', 'warning')
    }
  }

  const handleSaveChar = async () => {
    if (!charName.trim()) {
      onToast('请填写角色名称', 'warning')
      return
    }
    try {
      await saveComicCharacter({
        name: charName.trim(),
        description: charDesc.trim(),
        referenceAssetIds: charRefs,
      })
      setCharName('')
      setCharDesc('')
      setCharRefs([])
      await reloadAll()
      onToast('固定角色已保存', 'success')
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '保存角色失败', 'warning')
    }
  }

  return (
    <div className="pa-comic__modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="pa-comic__modal" role="dialog" aria-modal="true" aria-labelledby="pa-comic-engine-title">
        <div className="pa-comic__modal-head">
          <h3 id="pa-comic-engine-title">引擎、ComfyUI 工作流、StoryDiffusion 与角色库</h3>
          <button type="button" className="pa-comic__btn pa-comic__btn--sm" aria-label="关闭" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="pa-comic__modal-body">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="pa-comic__tabs">
              <button type="button" className="pa-comic__tab" data-active={tab === 'workflows'} onClick={() => setTab('workflows')}>
                <PlugsConnected size={14} aria-hidden="true" style={{ marginRight: 4 }} />ComfyUI 工作流 ({workflows.length})
              </button>
              <button type="button" className="pa-comic__tab" data-active={tab === 'storydiffusion'} onClick={() => setTab('storydiffusion')}>
                <Cpu size={14} aria-hidden="true" style={{ marginRight: 4 }} />StoryDiffusion 引擎
              </button>
              <button type="button" className="pa-comic__tab" data-active={tab === 'characters'} onClick={() => setTab('characters')}>
                <Users size={14} aria-hidden="true" style={{ marginRight: 4 }} />固定角色库 ({characters.length})
              </button>
            </div>
            <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => { onClose(); onOpenGlobalSettings() }}>
              前往设置中心配置 API Key
            </button>
          </div>

          {testResult && (
            <div className="pa-comic__alert" data-tone={testResult.ok ? undefined : 'danger'}>
              <span>
                {testResult.ok
                  ? <CheckCircle size={15} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6, color: 'var(--pa-success)' }} />
                  : <WarningCircle size={15} aria-hidden="true" style={{ verticalAlign: -2, marginRight: 6 }} />}
                {testResult.message}
              </span>
            </div>
          )}

          {tab === 'workflows' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="pa-comic__btn pa-comic__btn--sm" disabled={testing} onClick={() => void runEngineTest('online')}>
                  测试在线图片 API
                </button>
                <button type="button" className="pa-comic__btn pa-comic__btn--sm" disabled={testing} onClick={() => void runEngineTest('comfyui')}>
                  测试本机/远程 ComfyUI
                </button>
              </div>

              {workflows.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <strong style={{ fontSize: 13 }}>已保存的 ComfyUI 工作流</strong>
                  {workflows.map((wf) => (
                    <div key={wf.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 10, borderRadius: 10, background: 'var(--pa-bg-soft)', border: `1px solid ${selectedWorkflowId === wf.id ? 'var(--pa-gold-light)' : 'var(--pa-border-soft)'}` }}>
                      <div>
                        <strong style={{ fontSize: 13 }}>{wf.name}</strong>
                        <div className="pa-comic__muted">
                          用途：{wf.purpose} · {wf.verified ? '节点已核验' : '未核验（参考图能力已保守关闭）'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => { onWorkflowSelect(selectedWorkflowId === wf.id ? null : wf.id); onEngineChange('comfyui') }}>
                          {selectedWorkflowId === wf.id ? '取消选用' : '选用'}
                        </button>
                        <button type="button" className="pa-comic__btn pa-comic__btn--sm" disabled={testing} onClick={() => void runEngineTest('comfyui', wf.id)}>
                          核验节点
                        </button>
                        <button type="button" className="pa-comic__btn pa-comic__btn--sm pa-comic__btn--danger" onClick={async () => { await deleteComicWorkflow(wf.id); if (selectedWorkflowId === wf.id) onWorkflowSelect(null); await reloadAll() }}>
                          <Trash size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <section style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 12, borderRadius: 10, background: 'var(--pa-bg-soft)', border: '1px solid var(--pa-border-soft)' }}>
                <strong style={{ fontSize: 13, color: 'var(--pa-gold-light)' }}>导入 ComfyUI API Format 工作流与节点映射</strong>
                <div className="pa-comic__field-grid">
                  <label className="pa-comic__field">
                    <span>工作流名称</span>
                    <input type="text" className="pa-comic__input" value={wfName} onChange={(e) => setWfName(e.target.value)} placeholder="例如：SDXL 文生图预设" />
                  </label>
                  <label className="pa-comic__field">
                    <span>用途标签</span>
                    <select className="pa-comic__select" value={wfPurpose} onChange={(e) => setWfPurpose(e.target.value as ComicWorkflowRecord['purpose'])}>
                      <option value="textToImage">文生图 (textToImage)</option>
                      <option value="imageToImage">图生图 (imageToImage)</option>
                      <option value="styleRef">画风参考 (styleRef)</option>
                      <option value="characterRef">角色参考 (characterRef)</option>
                      <option value="multiRef">多参考图 (multiRef)</option>
                    </select>
                  </label>
                  <label className="pa-comic__field">
                    <span>正向提示词节点 ID / 字段</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input type="text" className="pa-comic__input" style={{ width: 70 }} value={wfPosNode} onChange={(e) => setWfPosNode(e.target.value)} placeholder="6" />
                      <input type="text" className="pa-comic__input" style={{ flex: 1 }} value={wfPosInput} onChange={(e) => setWfPosInput(e.target.value)} placeholder="text" />
                    </div>
                  </label>
                  <label className="pa-comic__field">
                    <span>负向提示词节点 ID / 字段</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input type="text" className="pa-comic__input" style={{ width: 70 }} value={wfNegNode} onChange={(e) => setWfNegNode(e.target.value)} placeholder="7" />
                      <input type="text" className="pa-comic__input" style={{ flex: 1 }} value={wfNegInput} onChange={(e) => setWfNegInput(e.target.value)} placeholder="text" />
                    </div>
                  </label>
                  <label className="pa-comic__field">
                    <span>尺寸节点 ID / Seed 节点 ID</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input type="text" className="pa-comic__input" style={{ flex: 1 }} value={wfWidthNode} onChange={(e) => setWfWidthNode(e.target.value)} placeholder="宽高节点 5" />
                      <input type="text" className="pa-comic__input" style={{ flex: 1 }} value={wfSeedNode} onChange={(e) => setWfSeedNode(e.target.value)} placeholder="Seed节点 3" />
                    </div>
                  </label>
                  <label className="pa-comic__field">
                    <span>输出节点 ID（逗号分隔）</span>
                    <input type="text" className="pa-comic__input" value={wfOutNode} onChange={(e) => setWfOutNode(e.target.value)} placeholder="9" />
                  </label>
                  <label className="pa-comic__field pa-comic__field--full">
                    <span>ComfyUI API Format JSON（不是界面版 nodes/links）</span>
                    <textarea className="pa-comic__input" rows={4} value={wfJson} onChange={(e) => setWfJson(e.target.value)} placeholder='{"3":{"class_type":"KSampler","inputs":{...}}, ...}' />
                  </label>
                </div>
                <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => void handleSaveWorkflow()}>
                  <Plus size={14} aria-hidden="true" />保存工作流
                </button>
              </section>
            </div>
          )}

          {tab === 'storydiffusion' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="pa-comic__alert">
                <span>
                  StoryDiffusion 是独立 Python 连续漫画引擎（Apache-2.0），推荐 20GB+ 显存（16GB 为实验适配），至少 3 张分镜、低显存模式最多 2 名角色。部署步骤见仓库 <code>engines/storydiffusion/README.md</code>。
                </span>
              </div>

              <div className="pa-comic__field-grid">
                <label className="pa-comic__field">
                  <span>Worker 地址（本机推荐 127.0.0.1:8196，远程须 HTTPS）</span>
                  <input type="text" className="pa-comic__input" value={sdConfig.endpoint} onChange={(e) => setSdConfig({ ...sdConfig, endpoint: e.target.value })} />
                </label>
                <label className="pa-comic__field">
                  <span>本地鉴权 Token（{sdConfig.hasToken ? '已保存，留空则保持不变' : '未设置'}）</span>
                  <input type="password" className="pa-comic__input" value={sdTokenInput} onChange={(e) => setSdTokenInput(e.target.value)} placeholder={sdConfig.hasToken ? '••••••••（留空保留原 Token）' : '输入启动 Worker 时的 STORYDIFFUSION_TOKEN'} />
                </label>
                <label className="pa-comic__field">
                  <span>基础模型 ID</span>
                  <input type="text" className="pa-comic__input" value={sdConfig.modelId} onChange={(e) => setSdConfig({ ...sdConfig, modelId: e.target.value })} />
                </label>
                <label className="pa-comic__field">
                  <span>推理模式</span>
                  <select className="pa-comic__select" value={sdConfig.mode} onChange={(e) => setSdConfig({ ...sdConfig, mode: e.target.value as 'text-only' | 'photomaker' })}>
                    <option value="text-only">纯文本一致性模式（支持双角色同框）</option>
                    <option value="photomaker">PhotoMaker 模式（单角色参考图，不支持双角色同框）</option>
                  </select>
                </label>
                <label className="pa-comic__field pa-comic__field--full" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <input type="checkbox" checked={sdConfig.lowVram} onChange={(e) => setSdConfig({ ...sdConfig, lowVram: e.target.checked })} />
                  <span>启用低显存模式（FP16 + CPU Offload + VAE Slicing，16GB 显卡实验适配）</span>
                </label>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="pa-comic__btn pa-comic__btn--primary pa-comic__btn--sm" onClick={() => void handleSaveSd()}>保存配置</button>
                <button type="button" className="pa-comic__btn pa-comic__btn--sm" disabled={testing} onClick={() => void runEngineTest('storydiffusion')}>测试 Worker 连接</button>
                <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => void runProbeEnv()}>检测本机显卡 / 内存 / Python</button>
              </div>

              {envInfo && (
                <div style={{ padding: 12, borderRadius: 10, background: 'var(--pa-bg-soft)', border: '1px solid var(--pa-border-soft)', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div><strong>系统：</strong>{envInfo.platform} · 内存 {(envInfo.totalRamBytes / 1024 ** 3).toFixed(1)} GB（可用 {(envInfo.freeRamBytes / 1024 ** 3).toFixed(1)} GB）{envInfo.diskFreeBytes ? ` · 数据盘可用 ${(envInfo.diskFreeBytes / 1024 ** 3).toFixed(1)} GB` : ''}</div>
                  <div><strong>显卡：</strong>{envInfo.gpu.available ? `${envInfo.gpu.name}（${((envInfo.gpu.vramBytes ?? 0) / 1024 ** 3).toFixed(1)} GB 显存，驱动 ${envInfo.gpu.driver ?? '未知'}）` : '未检测到 NVIDIA GPU'} · 评估：{envInfo.gpu.tier === 'recommended' ? '推荐运行' : envInfo.gpu.tier === 'experimental-16gb' ? '16GB 实验适配（不承诺全场景稳定）' : '不满足最低显存要求'}</div>
                  <div><strong>Python：</strong>{envInfo.python.available ? `${envInfo.python.version} (${envInfo.python.executable})` : '未检测到全局 Python（请使用独立 venv 安装）'}</div>
                </div>
              )}
            </div>
          )}

          {tab === 'characters' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p className="pa-comic__muted" style={{ margin: 0 }}>
                固定角色库用于在连载漫画中保持同一主角的外貌、发型和穿搭稳定。勾选固定角色后，仅作用于开启「固定角色」模式的作品。
              </p>

              <div className="pa-comic__field-grid">
                <label className="pa-comic__field">
                  <span>角色名称</span>
                  <input type="text" className="pa-comic__input" value={charName} onChange={(e) => setCharName(e.target.value)} placeholder="例如：小暖" />
                </label>
                <label className="pa-comic__field">
                  <span>参考图（可选）</span>
                  <div>
                    <input
                      ref={charFileRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      style={{ display: 'none' }}
                      onChange={async (e) => {
                        const f = e.target.files?.[0]
                        e.target.value = ''
                        if (!f) return
                        try {
                          const asset = await uploadComicImage(f, f.name, 'character')
                          setCharRefs((prev) => [...prev, asset.id].slice(0, 3))
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : '上传失败', 'warning')
                        }
                      }}
                    />
                    <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => charFileRef.current?.click()}>
                      <UploadSimple size={14} aria-hidden="true" />上传角色参考图 ({charRefs.length}/3)
                    </button>
                  </div>
                </label>
                <label className="pa-comic__field pa-comic__field--full">
                  <span>外貌与服装设定（英文或中文，越具体越稳定）</span>
                  <textarea className="pa-comic__input" rows={2} value={charDesc} onChange={(e) => setCharDesc(e.target.value)} placeholder="例如：栗棕色齐肩卷发，穿奶油粉色针织开衫和牛仔裙，温暖笑容" />
                </label>
              </div>
              <button type="button" className="pa-comic__btn pa-comic__btn--sm" onClick={() => void handleSaveChar()}>
                <Plus size={14} aria-hidden="true" />新增固定角色
              </button>

              {characters.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {characters.map((c) => (
                    <div key={c.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: 10, borderRadius: 10, background: 'var(--pa-bg-soft)', border: '1px solid var(--pa-border-soft)' }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        {c.referenceAssetIds[0] && (
                          <img className="pa-comic__block-thumb" src={assetUrl(c.referenceAssetIds[0])} alt={c.name} />
                        )}
                        <div>
                          <strong style={{ fontSize: 13 }}>{c.name}</strong>
                          <div className="pa-comic__muted">{c.description}</div>
                        </div>
                      </div>
                      <button type="button" className="pa-comic__btn pa-comic__btn--sm pa-comic__btn--danger" onClick={async () => { await deleteComicCharacter(c.id); await reloadAll() }}>
                        <Trash size={13} aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="pa-comic__modal-foot">
          <button type="button" className="pa-comic__btn pa-comic__btn--primary" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  )
}
