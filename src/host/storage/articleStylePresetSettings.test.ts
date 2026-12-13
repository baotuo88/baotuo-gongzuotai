import { describe, expect, it } from 'vitest'
import { SettingsRepository } from './SettingsRepository'

function createSettingsDatabase() {
  const rows = new Map<string, string>()
  return {
    rows,
    prepare(sql: string) {
      return {
        get(key: string) {
          if (sql.startsWith('SELECT value_json')) {
            const value_json = rows.get(key)
            return value_json === undefined ? undefined : { value_json }
          }
          return undefined
        },
        run(...params: unknown[]) {
          const key = String(params[0])
          if (sql.startsWith('DELETE FROM app_settings')) rows.delete(key)
          if (sql.startsWith('INSERT INTO app_settings')) rows.set(key, String(params[1] ?? ''))
          return { changes: 1 }
        },
      }
    },
  }
}

describe('article style preset storage', () => {
  it('persists, updates and removes reusable presets without a database migration', () => {
    const db = createSettingsDatabase()
    const settings = new SettingsRepository(db as never)
    const created = settings.saveArticleStylePreset({ name: ' 品牌风格 ', style: 'warm', styleInstruction: '温暖但不夸张', archetype: 'narrative', length: 'concise' })
    expect(created).toMatchObject({ name: '品牌风格', archetype: 'narrative', length: 'concise' })
    expect(settings.listArticleStylePresets()).toEqual([created])

    const updated = settings.saveArticleStylePreset({ id: created!.id, name: '专业风格', style: 'clear', styleInstruction: '先解释概念' })
    expect(updated).toMatchObject({ id: created!.id, name: '专业风格', style: 'clear', archetype: 'narrative', length: 'concise' })
    expect(updated?.createdAt).toBe(created?.createdAt)
    expect(settings.saveArticleStylePreset({ id: 'missing', name: '不存在', style: 'clear', styleInstruction: '' })).toBeNull()

    expect(settings.deleteArticleStylePreset(created!.id)).toBe(true)
    expect(settings.deleteArticleStylePreset(created!.id)).toBe(false)
    expect(settings.listArticleStylePresets()).toEqual([])
  })
})
