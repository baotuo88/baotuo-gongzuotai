import { afterEach, describe, expect, it, vi } from 'vitest'
import { isPrivateAsset, type AssetRecord } from '../../storage/assetRepository'
import { registerAssetRoutes } from './assets'
import { registerGraphicRoutes } from './graphic'
import type { ApiDeps, RegisterRoute } from './shared'

afterEach(() => vi.restoreAllMocks())

function routeFixture() {
  const privateAsset = { id: 'synthetic-private-id', privateBookId: 'synthetic-book', privatePurpose: 'source' } as AssetRecord
  const ordinaryAsset = { id: 'synthetic-ordinary-id', privateBookId: null, privatePurpose: null, sizeBytes: 42 } as AssetRecord
  const assets = {
    getById: vi.fn((id: string) => id === privateAsset.id ? privateAsset : id === ordinaryAsset.id ? ordinaryAsset : null),
    resolveAbsolutePath: vi.fn(), softDelete: vi.fn(() => true), restore: vi.fn(() => true),
    updateTags: vi.fn(() => true), hardDelete: vi.fn(() => true),
    listOrphans: vi.fn(() => ({ ids: [ordinaryAsset.id], freedBytes: ordinaryAsset.sizeBytes })),
  }
  const exports = { exportZip: vi.fn() }
  const routes = new Map<string, Parameters<RegisterRoute>[2]>()
  const register: RegisterRoute = (path, _methods, handler) => { routes.set(path, handler) }
  const deps = { assets, exports } as unknown as ApiDeps
  registerAssetRoutes(deps, register)
  registerGraphicRoutes(deps, register)
  const call = (name: string, method: string, body?: unknown, id?: string) => routes.get(`/api/paipiange.${name}`)!(new Request(`https://host.example/api/paipiange.${name}${id ? `?id=${id}` : ''}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) }))
  return { call, assets, exports, privateAsset, ordinaryAsset }
}

describe('generic asset routes private boundary', () => {
  it.each([
    ['asset', 'GET'], ['asset.delete', 'POST'], ['asset.restore', 'POST'],
    ['asset.tags', 'PATCH'], ['asset.purge', 'POST'],
  ])('refuses private IDs at %s', async (name, method) => {
    const { call, assets, privateAsset } = routeFixture()
    expect(isPrivateAsset(privateAsset)).toBe(true)
    const response = await call(name, method, method === 'PATCH' ? { tags: ['test'] } : undefined, privateAsset.id)
    expect(response.status).toBe(403)
    for (const method of [assets.resolveAbsolutePath, assets.softDelete, assets.restore, assets.updateTags, assets.hardDelete]) expect(method).not.toHaveBeenCalled()
  })

  it.each(['assets.batchdelete', 'assets.batchrestore'])('rejects mixed batches atomically at %s', async (name) => {
    const { call, assets, privateAsset, ordinaryAsset } = routeFixture()
    expect((await call(name, 'POST', { ids: [ordinaryAsset.id, privateAsset.id] })).status).toBe(403)
    expect(assets.softDelete).not.toHaveBeenCalled()
    expect(assets.restore).not.toHaveBeenCalled()
  })

  it.each([['asset.delete', 'POST'], ['asset.restore', 'POST'], ['asset.tags', 'PATCH'], ['asset.purge', 'POST']])('keeps normal asset operations working at %s', async (name, method) => {
    const { call, ordinaryAsset } = routeFixture()
    expect((await call(name, method, method === 'PATCH' ? { tags: ['test'] } : undefined, ordinaryAsset.id)).status).toBe(200)
  })

  it('reports protected assets and counts only actually freed bytes', async () => {
    const { call, assets, ordinaryAsset } = routeFixture()
    assets.hardDelete.mockReturnValue(false)
    expect((await call('asset.purge', 'POST', undefined, ordinaryAsset.id)).status).toBe(409)
    expect(await (await call('assets.purgeorphans', 'POST')).json()).toEqual({ ok: true, count: 0, freedBytes: 0 })
    assets.hardDelete.mockReturnValue(true)
    expect(await (await call('assets.purgeorphans', 'POST')).json()).toEqual({ ok: true, count: 1, freedBytes: 42 })
  })

  it('rejects private IDs manually supplied to the graphic publish/export endpoint', async () => {
    const { call, assets, exports, privateAsset } = routeFixture()
    expect((await call('graphic.export', 'POST', { assetIds: [privateAsset.id], title: 'synthetic' })).status).toBe(403)
    expect(assets.resolveAbsolutePath).not.toHaveBeenCalled()
    expect(exports.exportZip).not.toHaveBeenCalled()
  })
})
