import { existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PaipiangeDatabase } from './database'
import { SettingsRepository } from './SettingsRepository'

const temporaryRoots: string[] = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    if (root.startsWith(tmpdir())) rmSync(root, { recursive: true, force: true })
  }
})

async function openTemporaryStorage() {
  const root = join(tmpdir(), `paipiange-settings-test-${crypto.randomUUID()}`)
  temporaryRoots.push(root)
  return PaipiangeDatabase.open({ dataRoot: root })
}

describe('SettingsRepository', () => {
  it('persists and clears image-gen configs', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)

    repo.setLlmImageConfig({ baseUrl: 'https://api.example.com/v1', apiKey: 'secret-key', model: 'dall-e-3' })
    repo.setComfyUiConfig({ server: 'http://127.0.0.1:8188', checkpoint: 'sd.safetensors' })

    expect(repo.getLlmImageConfig()).toMatchObject({ model: 'dall-e-3', apiKey: 'secret-key' })
    expect(repo.getComfyUiConfig()).toMatchObject({ checkpoint: 'sd.safetensors' })

    repo.clearLlmImageConfig()
    expect(repo.getLlmImageConfig()).toBeNull()
    expect(repo.getComfyUiConfig()).not.toBeNull()
    storage.close()
  })

  it('never exposes the API key in the summary', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)

    repo.setLlmImageConfig({ baseUrl: 'https://api.example.com/v1', apiKey: 'top-secret', model: 'm' })
    const summary = repo.getImageGenSummary()

    expect(summary.llm).toMatchObject({ baseUrl: 'https://api.example.com/v1', model: 'm' })
    expect(JSON.stringify(summary)).not.toContain('top-secret')
    storage.close()
  })

  it('returns null for incomplete configs', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)
    expect(repo.getLlmImageConfig()).toBeNull()
    expect(repo.getComfyUiConfig()).toBeNull()
    expect(repo.getImageGenSummary()).toEqual({})
    storage.close()
  })

  it('defaults text-gen to deepseek-official and persists overrides', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)

    // 未配置时回退到官方适配器默认值
    expect(repo.getTextGenConfig()).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })

    repo.setTextGenConfig({ provider: 'pi-ai', model: 'gpt-4o' })
    expect(repo.getTextGenConfig()).toEqual({ provider: 'pi-ai', model: 'gpt-4o' })

    // 空白字段回退默认，避免空 provider 打到 llm 服务报错
    repo.setTextGenConfig({ provider: '  ', model: '' })
    expect(repo.getTextGenConfig()).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    storage.close()
  })

  it('manages multiple backends (create/list/update/remove)', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)

    expect(repo.listBackends()).toEqual([])

    const image = repo.createBackend({
      name: 'GPT 图片',
      kind: 'llm-image',
      llm: { baseUrl: 'https://api.example.com/v1', apiKey: 'secret-1', model: 'gpt-image-2.5' },
    })
    const text = repo.createBackend({
      name: '文字模型',
      kind: 'llm-text',
      text: { provider: 'huatu717333', model: 'deepseek-flash' },
    })
    const comfy = repo.createBackend({
      name: '本机 ComfyUI',
      kind: 'comfyui',
      comfyui: { server: 'http://127.0.0.1:8188', unet: 'u.safetensors', clip: 'c.safetensors', vae: 'v.safetensors' },
    })

    expect(repo.listBackends()).toHaveLength(3)
    expect(image.id).toMatch(/^backend-/)
    expect(text.text).toMatchObject({ provider: 'huatu717333' })

    // list 不应泄露 apiKey
    const listed = repo.listBackends()
    const listedImage = listed.find((b) => b.id === image.id)
    expect(listedImage?.llm?.apiKey).toBe('')
    expect(JSON.stringify(listed)).not.toContain('secret-1')

    // update
    const updated = repo.updateBackend(image.id, { name: 'GPT 图片 2' })
    expect(updated?.name).toBe('GPT 图片 2')
    expect(repo.updateBackend('nonexistent', { name: 'x' })).toBeNull()

    // remove
    expect(repo.removeBackend(text.id)).toBe(true)
    expect(repo.removeBackend('nonexistent')).toBe(false)
    expect(repo.listBackends()).toHaveLength(2)
    storage.close()
  })

  it('listBackendsWithSecrets returns real apiKey for host use', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)
    const created = repo.createBackend({
      name: 'S',
      kind: 'llm-image',
      llm: { baseUrl: 'https://x', apiKey: 'real-secret', model: 'm' },
    })
    const secrets = repo.listBackendsWithSecrets()
    expect(secrets.find((b) => b.id === created.id)?.llm?.apiKey).toBe('real-secret')
    storage.close()
  })

  it('persists the Muse2API image protocol while redacting its service key', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)
    const saved = repo.createBackend({
      name: 'Muse2API 图片', kind: 'llm-image',
      llm: { baseUrl: 'http://muse-service:3000/v1', apiKey: 'muse-secret', model: 'muse-image', protocol: 'muse2api' },
    })
    expect(saved.llm).toMatchObject({ protocol: 'muse2api', hasApiKey: true, apiKey: '' })
    expect(JSON.stringify(repo.listBackends())).not.toContain('muse-secret')
    expect(repo.listBackendsWithSecrets()[0].llm).toMatchObject({ protocol: 'muse2api', apiKey: 'muse-secret' })
    storage.close()
  })

  it('stores WeChat credentials host-side and only exposes a redacted summary', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)
    repo.setWechatChannelConfig({ appId: 'wx-example', appSecret: 'wechat-secret', defaultAuthor: '匿名作者' })

    expect(repo.getWechatChannelConfig()).toEqual({ appId: 'wx-example', appSecret: 'wechat-secret', defaultAuthor: '匿名作者' })
    const summary = repo.getWechatChannelSummary()
    expect(summary.configured).toBe(true)
    expect(summary.appId).toBe('wx-example')
    expect(summary.defaultAuthor).toBe('匿名作者')
    expect(summary.hasAppSecret).toBe(true)
    expect(summary.accounts).toEqual([])
    expect(summary.activeId).toBeNull()
    expect(JSON.stringify(summary)).not.toContain('wechat-secret')

    repo.clearWechatChannelConfig()
    expect(repo.getWechatChannelConfig()).toBeNull()
    storage.close()
  })

  it('manages multiple WeChat accounts and switches the active one', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)

    const a = repo.saveWechatAccount({ name: '主号', appId: 'wx-main', appSecret: 's1', defaultAuthor: '作者A' })
    const b = repo.saveWechatAccount({ name: '小号', appId: 'wx-sub', appSecret: 's2' })

    expect(repo.listWechatAccounts()).toHaveLength(2)
    // 首个账号自动激活。
    expect(repo.getActiveWechatAccountId()).toBe(a.id)

    // 激活 b 后，发布配置应指向 b。
    repo.setActiveWechatAccount(b.id)
    expect(repo.getWechatChannelConfig()).toEqual({ appId: 'wx-sub', appSecret: 's2', defaultAuthor: '' })

    // 脱敏：前端列表不含 appSecret。
    const list = repo.listWechatAccounts()
    expect(JSON.stringify(list)).not.toContain('s1')
    expect(JSON.stringify(list)).not.toContain('s2')

    // 移除激活账号后自动回退到剩余第一个。
    repo.removeWechatAccount(b.id)
    expect(repo.getActiveWechatAccountId()).toBe(a.id)
    storage.close()
  })

  it('stores a bounded automatic backup policy', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)

    expect(repo.getBackupPolicy()).toEqual({ enabled: true, intervalDays: 7, retention: 5, lastRunAt: null })
    expect(repo.setBackupPolicy({ enabled: false, intervalDays: 999, retention: 0, lastRunAt: '2026-11-20T00:00:00.000Z' })).toEqual({
      enabled: false,
      intervalDays: 30,
      retention: 1,
      lastRunAt: '2026-11-20T00:00:00.000Z',
    })
    storage.close()
  })

  it('persists reusable article style presets with bounded input and update/delete support', async () => {
    const storage = await openTemporaryStorage()
    const repo = new SettingsRepository(storage.db)

    expect(repo.listArticleStylePresets()).toEqual([])
    const created = repo.saveArticleStylePreset({
      name: '  品牌叙事  ',
      style: 'warm',
      styleInstruction: '多用具体场景，避免夸张承诺。',
      archetype: 'narrative',
      length: 'inDepth',
    })
    expect(created).toMatchObject({ name: '品牌叙事', style: 'warm', styleInstruction: '多用具体场景，避免夸张承诺。', archetype: 'narrative', length: 'inDepth' })
    expect(repo.listArticleStylePresets()).toEqual([created])

    const updated = repo.saveArticleStylePreset({
      id: created!.id,
      name: '专业科普',
      style: 'clear',
      styleInstruction: '先解释术语，再给出例子。',
    })
    expect(updated).toMatchObject({ id: created!.id, name: '专业科普', style: 'clear' })
    expect(updated?.createdAt).toBe(created?.createdAt)
    expect(repo.saveArticleStylePreset({ id: 'missing', name: '不存在', style: 'clear', styleInstruction: '' })).toBeNull()
    expect(repo.deleteArticleStylePreset(created!.id)).toBe(true)
    expect(repo.deleteArticleStylePreset(created!.id)).toBe(false)
    expect(repo.listArticleStylePresets()).toEqual([])
    storage.close()
  })
})
