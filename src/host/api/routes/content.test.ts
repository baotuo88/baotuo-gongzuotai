import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PaipiangeDatabase } from '../../storage/database'
import { TemplateRepository } from '../../storage/templateRepository'
import { registerContentRoutes } from './content'
import type { ApiDeps, RegisterRoute } from './shared'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('DELETE /api/paipiange.templates', () => {
  it('deletes an existing template and rejects missing or unknown ids', async () => {
    const root = join(tmpdir(), `paipiange-content-route-${randomUUID()}`)
    roots.push(root)
    const storage = await PaipiangeDatabase.open({ dataRoot: root, seedBuiltin: false })
    try {
      const templates = new TemplateRepository(storage.db)
      const created = templates.create({ category: '文章', name: '待删除模板', promptTemplate: '写一段{{主题}}' })

      const handlers = new Map<string, (request: Request) => Response | Promise<Response>>()
      const register: RegisterRoute = (path, _methods, handler) => {
        handlers.set(path, handler)
      }
      registerContentRoutes({ templates } as unknown as ApiDeps, register)
      const handler = handlers.get('/api/paipiange.templates')
      expect(handler).toBeDefined()

      const missingRes = await handler!(new Request('http://127.0.0.1/api/paipiange.templates', { method: 'DELETE' }))
      expect(missingRes.status).toBe(400)

      const notFoundRes = await handler!(new Request('http://127.0.0.1/api/paipiange.templates?id=does-not-exist', { method: 'DELETE' }))
      expect(notFoundRes.status).toBe(404)

      const okRes = await handler!(new Request(`http://127.0.0.1/api/paipiange.templates?id=${encodeURIComponent(created.id)}`, { method: 'DELETE' }))
      expect(okRes.status).toBe(200)
      expect(await okRes.json()).toEqual({ ok: true, id: created.id })
      expect(templates.getById(created.id)).toBeNull()
    } finally {
      storage.close()
    }
  })
})
