import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'tsdown'

/**
 * 把 `src/host/assets/` 下的内置资源拷到 `lib/assets/`，随插件包分发。
 *
 * 体积优化：`couple-comic/` 与 `template-covers/` 两个大图目录（约 22MB）已改为
 * 运行时按需下载（见 src/host/storage/remoteAssets.ts），不再打进 tarball；
 * 这里只拷贝轻量的 `styles.json`（供 videogen 样式库读取）。
 *
 * tsdown 无内置 copy 能力，这里用 writeBundle 钩子在产物落地后补一次拷贝。
 */
function copyAssetsPlugin() {
  const projectRoot = dirname(fileURLToPath(import.meta.url))
  const sourceDir = join(projectRoot, 'src/host/assets')
  const targetDir = 'assets'
  // 排除改为远程下载/远程引用的图片目录（保持打包瘦身）
  // couple-comic / template-covers：host 侧 remoteAssets 按需下载缓存
  // carousel：首页轮播图，前端 jsDelivr 直接引用（defaultCarousel.ts），不打进 tarball
  const EXCLUDE_DIRS = new Set(['couple-comic', 'template-covers', 'carousel'])
  return {
    name: 'paipiange-copy-assets',
    writeBundle() {
      const outDir = join(projectRoot, 'lib')
      if (!existsSync(sourceDir)) return
      const copy = (src: string, dst: string) => {
        if (!existsSync(src)) return
        const files = readdirSync(src)
        for (const f of files) {
          const s = join(src, f)
          const d = join(dst, f)
          if (statSync(s).isDirectory()) {
            if (EXCLUDE_DIRS.has(f)) continue
            mkdirSync(d, { recursive: true })
            copy(s, d)
          } else {
            mkdirSync(dirname(d), { recursive: true })
            copyFileSync(s, d)
          }
        }
      }
      copy(sourceDir, join(outDir, targetDir))
    },
  }
}

/**
 * 把 `src/host/native/` 下的 better-sqlite3 原生二进制拷到 `lib/native/`，随 Web 服务分发。
 * Docker 构建阶段生成目标 Linux/Node ABI 的绑定，运行时由 `nativeBinding` 直接加载。
 */
function copyNativePlugin() {
  const projectRoot = dirname(fileURLToPath(import.meta.url))
  const sourceDir = join(projectRoot, 'src/host/native')
  const targetDir = 'native'
  return {
    name: 'paipiange-copy-native',
    writeBundle() {
      const outDir = join(projectRoot, 'lib')
      if (!existsSync(sourceDir)) return
      const copy = (src: string, dst: string) => {
        if (!existsSync(src)) return
        const files = readdirSync(src)
        for (const f of files) {
          const s = join(src, f)
          const d = join(dst, f)
          if (statSync(s).isDirectory()) {
            mkdirSync(d, { recursive: true })
            copy(s, d)
          } else {
            mkdirSync(dirname(d), { recursive: true })
            copyFileSync(s, d)
          }
        }
      }
      copy(sourceDir, join(outDir, targetDir))
    },
  }
}

/**
 * 把 vendored 的 better-sqlite3 纯 JS wrapper 拷到 `lib/vendor/better-sqlite3/`，随 Web 服务分发。
 * wrapper 是 CJS（`module.exports = require('./database')`），运行时由 nativeBinding.ts 经
 * `createRequire` 动态加载，配合内置的 Node ABI 二进制（lib/native）使用，避免运行镜像安装期编译。
 */
function copyVendorPlugin() {
  const projectRoot = dirname(fileURLToPath(import.meta.url))
  const sourceDir = join(projectRoot, 'src/host/vendor/better-sqlite3')
  return {
    name: 'paipiange-copy-vendor',
    writeBundle() {
      const outDir = join(projectRoot, 'lib')
      if (!existsSync(sourceDir)) return
      const copy = (src: string, dst: string) => {
        if (!existsSync(src)) return
        const files = readdirSync(src)
        for (const f of files) {
          const s = join(src, f)
          const d = join(dst, f)
          if (statSync(s).isDirectory()) {
            mkdirSync(d, { recursive: true })
            copy(s, d)
          } else {
            mkdirSync(dirname(d), { recursive: true })
            copyFileSync(s, d)
          }
        }
      }
      copy(sourceDir, join(outDir, 'vendor', 'better-sqlite3'))
    },
  }
}

/**
 * 把 vendored 的本地视频双引擎（Remotion + Three.js）原样拷到 `lib/videoEngine/`。
 * 引擎是纯 ESM JS（含 `import.meta.url`、`createRequire`、动态 import、.py 脚本、
 * 字体与影核广场模板），必须按目录结构落盘，由 remotionEngine.ts 在运行时动态 import，
 * 不能打进 bundle（否则 `import.meta.url` 指向 lib/index.js，路径解析全部失效）。
 *
 * 体积优化：`packages/shared/fonts/` 里的两个 WOFF2 字体（约 9MB）改为运行时按需
 * 下载（remotionEngine.ts 预下载后经 PAIPIANGE_FONTS_DIR 注入），此处排除不拷贝。
 */
function copyVideoEnginePlugin() {
  const projectRoot = dirname(fileURLToPath(import.meta.url))
  const sourceDir = join(projectRoot, 'src/host/videoEngine')
  return {
    name: 'paipiange-copy-video-engine',
    writeBundle() {
      const outDir = join(projectRoot, 'lib')
      if (!existsSync(sourceDir)) return
      const copy = (src: string, dst: string) => {
        if (!existsSync(src)) return
        const files = readdirSync(src)
        for (const f of files) {
          const s = join(src, f)
          const d = join(dst, f)
          if (statSync(s).isDirectory()) {
            mkdirSync(d, { recursive: true })
            copy(s, d)
          } else {
            // 排除字体文件（运行时按需下载），但保留 LICENSES.md 等轻量文件
            if (f.endsWith('.woff2') && src.endsWith(join('packages', 'shared', 'fonts'))) continue
            mkdirSync(dirname(d), { recursive: true })
            copyFileSync(s, d)
          }
        }
      }
      copy(sourceDir, join(outDir, 'videoEngine'))
    },
  }
}

const hostExternals = [
  // vendored 本地视频引擎：运行时由 remotionEngine.ts 动态 import（copy 到 lib/videoEngine），
  // 不能打进 bundle。这里把整个目录路径 external，避免 tsdown 尝试编译其 ESM 源码。
  /videoEngine[\\/]/,
  // vendored better-sqlite3 JS wrapper：运行时由 nativeBinding.ts 经 createRequire 动态
  // 加载（copy 到 lib/vendor），不能打进 bundle。
  /vendor[\\/]better-sqlite3[\\/]/,
]

export default defineConfig({
  entry: { server: 'src/server/index.ts' },
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  clean: true,
  dts: false,
  external: hostExternals,
  plugins: [copyAssetsPlugin(), copyNativePlugin(), copyVendorPlugin(), copyVideoEnginePlugin()],
  outExtensions: () => ({ js: '.js' }),
})
