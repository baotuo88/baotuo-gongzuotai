import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// 发布完整性测试：验证独立 Web 服务的包入口与产物契约。

const here = dirname(fileURLToPath(import.meta.url))
// src/host/package.test.ts -> src/host -> src -> project root
const projectRoot = resolve(here, '..', '..')

interface PackageJson {
  name: string
  version: string
  main: string
  exports: Record<string, string>
  files: string[]
  dependencies: Record<string, string>
  optionalDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

function readPackage(): PackageJson {
  return JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'))
}

describe('standalone Web packaging contract', () => {
  it('exposes the independent Web server entry', () => {
    const pkg = readPackage()
    expect(pkg.name).toBe('paipiange-web')
    expect(pkg.main).toBe('./lib/server.js')
    expect(pkg.exports['.']).toBe('./lib/server.js')
  })

  it('does not declare a Harness plugin entry', () => {
    const pkg = readPackage()
    expect(pkg).not.toHaveProperty('dsh')
  })

  it('ships the server and public documentation without plugin metadata', () => {
    const pkg = readPackage()
    expect(pkg.files).toEqual(['lib', 'locale', 'README.md', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.md'])
  })

  it('keeps better-sqlite3 out of runtime dependencies so install never compiles it', () => {
    const pkg = readPackage()
    // 根治：better-sqlite3 绝不能作为 dependencies 或 optionalDependencies——否则 pnpm/npm
    // 安装时会触发其 install 脚本（prebuild-install || node-gyp rebuild），在缺
    // Python/C++ 工具链的机器上直接让整个安装 exit code 1。
    // 运行时用 vendored 的纯 JS wrapper + 内置 Electron ABI 二进制（nativeBinding），
    // 完全不依赖 npm 的 better-sqlite3。它只作为 devDependency 供本机测试（标准 Node ABI）。
    expect(pkg.dependencies['better-sqlite3']).toBeUndefined()
    expect(pkg.optionalDependencies?.['better-sqlite3']).toBeUndefined()
    expect(pkg.devDependencies?.['better-sqlite3']).toBe('12.11.1')
    expect(pkg.dependencies['@deepseek-ai/cordis']).toBeUndefined()
  })
})
